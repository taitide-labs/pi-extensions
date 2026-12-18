import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export interface KnowledgeCutoffConfig {
  readonly models: Readonly<Record<string, string>>;
}

export type KnowledgeCutoffConfigLoadResult =
  | { readonly status: "absent"; readonly config: KnowledgeCutoffConfig }
  | { readonly status: "valid"; readonly path: string; readonly config: KnowledgeCutoffConfig }
  | {
      readonly status: "invalid";
      readonly path: string;
      readonly error: string;
      readonly config: KnowledgeCutoffConfig;
    };

export interface ModelIdentity {
  readonly id: string;
  readonly provider?: string;
}

export const DEFAULT_KNOWLEDGE_CUTOFF_CONFIG: KnowledgeCutoffConfig = {
  models: {},
};

const CUTOFF_MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const REGEX_SPECIAL_CHARS = /[.+?^${}()|[\]\\]/g;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isErrnoWithCode(error: unknown, code: string): boolean {
  return isPlainRecord(error) && error.code === code;
}

function matchesModelPattern(pattern: string, target: string): boolean {
  if (!pattern.includes("*")) {
    return pattern === target;
  }
  const regexSource = `^${pattern.replace(REGEX_SPECIAL_CHARS, "\\$&").replace(/\*/g, ".*")}$`;
  return new RegExp(regexSource).test(target);
}

export function parseKnowledgeCutoffConfig(
  raw: unknown,
): { ok: true; config: KnowledgeCutoffConfig } | { ok: false; error: string } {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "root value must be a JSON object" };
  }

  const entries: Array<[string, string]> = [];
  const seen = new Set<string>();
  if (raw.models !== undefined) {
    if (!isPlainRecord(raw.models)) {
      return { ok: false, error: "models must be an object" };
    }
    for (const [rawPattern, rawCutoff] of Object.entries(raw.models)) {
      const pattern = rawPattern.trim();
      if (pattern === "") {
        return { ok: false, error: "models keys must not be empty" };
      }
      if (seen.has(pattern)) {
        return { ok: false, error: `duplicate model pattern "${pattern}"` };
      }
      if (typeof rawCutoff !== "string" || !CUTOFF_MONTH_PATTERN.test(rawCutoff)) {
        return {
          ok: false,
          error: `models["${pattern}"] must be a YYYY-MM month string`,
        };
      }
      seen.add(pattern);
      entries.push([pattern, rawCutoff]);
    }
  }

  return { ok: true, config: { models: Object.fromEntries(entries) } };
}

function getDefaultKnowledgeCutoffConfigPath(): string {
  return join(getAgentDir(), "knowledge-cutoff.json");
}

export function loadKnowledgeCutoffConfig(
  configPath: string = getDefaultKnowledgeCutoffConfigPath(),
): KnowledgeCutoffConfigLoadResult {
  let rawText: string;
  try {
    rawText = readFileSync(configPath, "utf8");
  } catch (error) {
    if (isErrnoWithCode(error, "ENOENT")) {
      return { status: "absent", config: DEFAULT_KNOWLEDGE_CUTOFF_CONFIG };
    }
    const message = error instanceof Error ? error.message : String(error);
    return {
      status: "invalid",
      path: configPath,
      error: message,
      config: DEFAULT_KNOWLEDGE_CUTOFF_CONFIG,
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      status: "invalid",
      path: configPath,
      error: `Invalid JSON: ${message}`,
      config: DEFAULT_KNOWLEDGE_CUTOFF_CONFIG,
    };
  }

  const validated = parseKnowledgeCutoffConfig(parsedJson);
  if (!validated.ok) {
    return {
      status: "invalid",
      path: configPath,
      error: validated.error,
      config: DEFAULT_KNOWLEDGE_CUTOFF_CONFIG,
    };
  }

  return { status: "valid", path: configPath, config: validated.config };
}

interface PatternMatch {
  readonly pattern: string;
  readonly cutoff: string;
  readonly exactTier: 0 | 1 | 2;
  readonly matchedQualified: boolean;
  readonly literalChars: number;
}

export function resolveKnowledgeCutoff(
  model: ModelIdentity | undefined,
  config: KnowledgeCutoffConfig,
): string | undefined {
  if (!model) {
    return undefined;
  }

  const qualifiedId = model.provider ? `${model.provider}/${model.id}` : undefined;
  const matches: PatternMatch[] = [];

  for (const [pattern, cutoff] of Object.entries(config.models)) {
    const isExact = !pattern.includes("*");
    const matchesQualified = qualifiedId !== undefined && matchesModelPattern(pattern, qualifiedId);
    const matchesId = matchesModelPattern(pattern, model.id);

    if (!matchesQualified && !matchesId) {
      continue;
    }

    const exactTier: 0 | 1 | 2 = isExact ? (matchesQualified ? 0 : 1) : 2;
    matches.push({
      pattern,
      cutoff,
      exactTier,
      matchedQualified: matchesQualified,
      literalChars: pattern.replace(/\*/g, "").length,
    });
  }

  if (matches.length === 0) {
    return undefined;
  }

  matches.sort((left, right) => {
    if (left.exactTier !== right.exactTier) {
      return left.exactTier - right.exactTier;
    }
    if (left.literalChars !== right.literalChars) {
      return right.literalChars - left.literalChars;
    }
    if (left.matchedQualified !== right.matchedQualified) {
      return left.matchedQualified ? -1 : 1;
    }
    return left.pattern.localeCompare(right.pattern);
  });

  return matches[0]?.cutoff;
}
