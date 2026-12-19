import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export type SummaryThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export type ModelSelector =
  | {
      readonly kind: "current";
      readonly thinkingLevel?: SummaryThinkingLevel;
    }
  | {
      readonly kind: "explicit";
      readonly provider: string;
      readonly id: string;
      readonly thinkingLevel?: SummaryThinkingLevel;
    };

interface SearchAutoSummaryConfig {
  readonly enabled: boolean;
  readonly model?: ModelSelector;
  readonly maxOutputTokens: number;
}

export interface SearchConfig {
  readonly model?: string;
  readonly maxOutputTokens: number;
  readonly timeoutMs: number;
  readonly codexVersion: string;
  readonly autoSummary: SearchAutoSummaryConfig;
}

export interface FetchConfig {
  readonly timeoutMs: number;
  readonly maxBytes: number;
  readonly maxChars: number;
  readonly allowPrivateNetwork: boolean;
  readonly summaryModel?: ModelSelector;
  readonly summaryMaxOutputTokens: number;
}

export interface WebToolsConfig {
  readonly search: SearchConfig;
  readonly fetch: FetchConfig;
}

export type WebToolsConfigLoadResult =
  | { readonly status: "absent"; readonly path: string; readonly config: WebToolsConfig }
  | { readonly status: "valid"; readonly path: string; readonly config: WebToolsConfig }
  | {
      readonly status: "invalid";
      readonly path: string;
      readonly error: string;
      readonly config: WebToolsConfig;
    };

export const DEFAULT_WEB_TOOLS_CONFIG: WebToolsConfig = {
  search: {
    maxOutputTokens: 4000,
    timeoutMs: 60_000,
    codexVersion: "0.118.0",
    autoSummary: {
      enabled: false,
      maxOutputTokens: 1500,
    },
  },
  fetch: {
    timeoutMs: 15_000,
    maxBytes: 5 * 1024 * 1024,
    maxChars: 30_000,
    allowPrivateNetwork: false,
    summaryMaxOutputTokens: 2000,
  },
};

const THINKING_LEVELS: ReadonlySet<string> = new Set<SummaryThinkingLevel>([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isErrnoWithCode(error: unknown, code: string): boolean {
  return isPlainRecord(error) && error.code === code;
}

function isSummaryThinkingLevel(value: string): value is SummaryThinkingLevel {
  return THINKING_LEVELS.has(value);
}

function parsePositiveInt(
  value: unknown,
  field: string,
  fallback: number,
): { ok: true; value: number } | { ok: false; error: string } {
  if (value === undefined) {
    return { ok: true, value: fallback };
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    return { ok: false, error: `${field} must be a positive integer` };
  }
  return { ok: true, value };
}

function parseBoolean(
  value: unknown,
  field: string,
  fallback: boolean,
): { ok: true; value: boolean } | { ok: false; error: string } {
  if (value === undefined) {
    return { ok: true, value: fallback };
  }
  if (typeof value !== "boolean") {
    return { ok: false, error: `${field} must be a boolean` };
  }
  return { ok: true, value };
}

function parseNonEmptyString(
  value: unknown,
  field: string,
): { ok: true; value: string | undefined } | { ok: false; error: string } {
  if (value === undefined) {
    return { ok: true, value: undefined };
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    return { ok: false, error: `${field} must be a non-empty string` };
  }
  return { ok: true, value: value.trim() };
}

export function parseModelSelector(
  value: unknown,
  field: string,
): { ok: true; value: ModelSelector | undefined } | { ok: false; error: string } {
  if (value === undefined) {
    return { ok: true, value: undefined };
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    return {
      ok: false,
      error: `${field} must be a "provider/model-id[:thinking]" or "current[:thinking]" string`,
    };
  }
  const trimmed = value.trim();
  const colonIndex = trimmed.lastIndexOf(":");
  let base = trimmed;
  let thinkingLevel: SummaryThinkingLevel | undefined;
  if (colonIndex > 0) {
    const suffix = trimmed.slice(colonIndex + 1);
    if (isSummaryThinkingLevel(suffix)) {
      base = trimmed.slice(0, colonIndex);
      thinkingLevel = suffix;
    }
  }
  if (base === "current") {
    return {
      ok: true,
      value: {
        kind: "current",
        ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
      },
    };
  }
  const slashIndex = base.indexOf("/");
  if (slashIndex <= 0 || slashIndex >= base.length - 1) {
    return {
      ok: false,
      error: `${field} must use "provider/model-id" or "current" (optional ":thinking") format`,
    };
  }
  return {
    ok: true,
    value: {
      kind: "explicit",
      provider: base.slice(0, slashIndex),
      id: base.slice(slashIndex + 1),
      ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
    },
  };
}

function parseAutoSummaryConfig(
  raw: unknown,
): { ok: true; value: SearchAutoSummaryConfig } | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true, value: DEFAULT_WEB_TOOLS_CONFIG.search.autoSummary };
  }
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "search.autoSummary must be an object" };
  }

  const enabled = parseBoolean(
    raw.enabled,
    "search.autoSummary.enabled",
    DEFAULT_WEB_TOOLS_CONFIG.search.autoSummary.enabled,
  );
  if (!enabled.ok) {
    return enabled;
  }

  const model = parseModelSelector(raw.model, "search.autoSummary.model");
  if (!model.ok) {
    return model;
  }

  const maxOutputTokens = parsePositiveInt(
    raw.maxOutputTokens,
    "search.autoSummary.maxOutputTokens",
    DEFAULT_WEB_TOOLS_CONFIG.search.autoSummary.maxOutputTokens,
  );
  if (!maxOutputTokens.ok) {
    return maxOutputTokens;
  }

  return {
    ok: true,
    value: {
      enabled: enabled.value,
      ...(model.value !== undefined ? { model: model.value } : {}),
      maxOutputTokens: maxOutputTokens.value,
    },
  };
}

function parseSearchConfig(
  raw: unknown,
): { ok: true; value: SearchConfig } | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true, value: DEFAULT_WEB_TOOLS_CONFIG.search };
  }
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "search must be an object" };
  }

  const model = parseNonEmptyString(raw.model, "search.model");
  if (!model.ok) {
    return model;
  }

  const maxOutputTokens = parsePositiveInt(
    raw.maxOutputTokens,
    "search.maxOutputTokens",
    DEFAULT_WEB_TOOLS_CONFIG.search.maxOutputTokens,
  );
  if (!maxOutputTokens.ok) {
    return maxOutputTokens;
  }

  const timeoutMs = parsePositiveInt(
    raw.timeoutMs,
    "search.timeoutMs",
    DEFAULT_WEB_TOOLS_CONFIG.search.timeoutMs,
  );
  if (!timeoutMs.ok) {
    return timeoutMs;
  }

  const codexVersion = parseNonEmptyString(raw.codexVersion, "search.codexVersion");
  if (!codexVersion.ok) {
    return codexVersion;
  }

  const autoSummary = parseAutoSummaryConfig(raw.autoSummary);
  if (!autoSummary.ok) {
    return autoSummary;
  }

  return {
    ok: true,
    value: {
      ...(model.value !== undefined ? { model: model.value } : {}),
      maxOutputTokens: maxOutputTokens.value,
      timeoutMs: timeoutMs.value,
      codexVersion: codexVersion.value ?? DEFAULT_WEB_TOOLS_CONFIG.search.codexVersion,
      autoSummary: autoSummary.value,
    },
  };
}

function parseFetchConfig(
  raw: unknown,
): { ok: true; value: FetchConfig } | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true, value: DEFAULT_WEB_TOOLS_CONFIG.fetch };
  }
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "fetch must be an object" };
  }

  const timeoutMs = parsePositiveInt(
    raw.timeoutMs,
    "fetch.timeoutMs",
    DEFAULT_WEB_TOOLS_CONFIG.fetch.timeoutMs,
  );
  if (!timeoutMs.ok) {
    return timeoutMs;
  }

  const maxBytes = parsePositiveInt(
    raw.maxBytes,
    "fetch.maxBytes",
    DEFAULT_WEB_TOOLS_CONFIG.fetch.maxBytes,
  );
  if (!maxBytes.ok) {
    return maxBytes;
  }

  const maxChars = parsePositiveInt(
    raw.maxChars,
    "fetch.maxChars",
    DEFAULT_WEB_TOOLS_CONFIG.fetch.maxChars,
  );
  if (!maxChars.ok) {
    return maxChars;
  }

  const allowPrivateNetwork = parseBoolean(
    raw.allowPrivateNetwork,
    "fetch.allowPrivateNetwork",
    DEFAULT_WEB_TOOLS_CONFIG.fetch.allowPrivateNetwork,
  );
  if (!allowPrivateNetwork.ok) {
    return allowPrivateNetwork;
  }

  const summaryModel = parseModelSelector(raw.summaryModel, "fetch.summaryModel");
  if (!summaryModel.ok) {
    return summaryModel;
  }

  const summaryMaxOutputTokens = parsePositiveInt(
    raw.summaryMaxOutputTokens,
    "fetch.summaryMaxOutputTokens",
    DEFAULT_WEB_TOOLS_CONFIG.fetch.summaryMaxOutputTokens,
  );
  if (!summaryMaxOutputTokens.ok) {
    return summaryMaxOutputTokens;
  }

  return {
    ok: true,
    value: {
      timeoutMs: timeoutMs.value,
      maxBytes: maxBytes.value,
      maxChars: maxChars.value,
      allowPrivateNetwork: allowPrivateNetwork.value,
      ...(summaryModel.value !== undefined ? { summaryModel: summaryModel.value } : {}),
      summaryMaxOutputTokens: summaryMaxOutputTokens.value,
    },
  };
}

export function parseWebToolsConfig(
  raw: unknown,
): { ok: true; config: WebToolsConfig } | { ok: false; error: string } {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "root value must be a JSON object" };
  }

  const search = parseSearchConfig(raw.search);
  if (!search.ok) {
    return search;
  }

  const fetch = parseFetchConfig(raw.fetch);
  if (!fetch.ok) {
    return fetch;
  }

  return {
    ok: true,
    config: {
      search: search.value,
      fetch: fetch.value,
    },
  };
}

function getDefaultWebToolsConfigPath(): string {
  return join(getAgentDir(), "web-tools.json");
}

export function loadWebToolsConfig(
  configPath: string = getDefaultWebToolsConfigPath(),
): WebToolsConfigLoadResult {
  let rawText: string;
  try {
    rawText = readFileSync(configPath, "utf8");
  } catch (error) {
    if (isErrnoWithCode(error, "ENOENT")) {
      return { status: "absent", path: configPath, config: DEFAULT_WEB_TOOLS_CONFIG };
    }
    const message = error instanceof Error ? error.message : String(error);
    return {
      status: "invalid",
      path: configPath,
      error: message,
      config: DEFAULT_WEB_TOOLS_CONFIG,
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
      config: DEFAULT_WEB_TOOLS_CONFIG,
    };
  }

  const validated = parseWebToolsConfig(parsedJson);
  if (!validated.ok) {
    return {
      status: "invalid",
      path: configPath,
      error: validated.error,
      config: DEFAULT_WEB_TOOLS_CONFIG,
    };
  }

  return { status: "valid", path: configPath, config: validated.config };
}
