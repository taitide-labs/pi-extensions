import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export type ToolDisplay = "inline" | "collapse" | "hide" | "direct";

interface NamespaceConfig {
  readonly description?: string;
  readonly display?: ToolDisplay;
  readonly tools?: readonly string[];
}

interface ToolDisplayConfig {
  readonly display: ToolDisplay;
}

export interface CodemodeCatalogConfig {
  readonly defaultDisplay?: ToolDisplay;
  readonly maxNamespaceToolNames: number;
  readonly namespaces: Readonly<Record<string, NamespaceConfig>>;
  readonly tools: Readonly<Record<string, ToolDisplayConfig>>;
}

export type ConfigLoadResult =
  | { readonly status: "absent"; readonly config: CodemodeCatalogConfig }
  | { readonly status: "valid"; readonly path: string; readonly config: CodemodeCatalogConfig }
  | {
      readonly status: "invalid";
      readonly path: string;
      readonly error: string;
      readonly config: CodemodeCatalogConfig;
    };

const DEFAULT_MAX_NAMESPACE_TOOL_NAMES = 20;
export const FALLBACK_NAMESPACE_NAME = "general";
export const FALLBACK_NAMESPACE_DESCRIPTION = "General tools";

export const DEFAULT_CATALOG_CONFIG: CodemodeCatalogConfig = {
  maxNamespaceToolNames: DEFAULT_MAX_NAMESPACE_TOOL_NAMES,
  namespaces: {},
  tools: {},
};

const REGEX_SPECIAL_CHARS = /[.+?^${}()|[\]\\]/g;
const TOOL_DISPLAY_VALUES_HINT = '"inline", "collapse", "hide", or "direct"';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isToolDisplay(value: unknown): value is ToolDisplay {
  return value === "inline" || value === "collapse" || value === "hide" || value === "direct";
}

function isErrnoWithCode(error: unknown, code: string): boolean {
  return isPlainRecord(error) && error.code === code;
}

function validateNamespaceConfig(
  nsName: string,
  raw: unknown,
): { ok: true; value: NamespaceConfig } | { ok: false; error: string } {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: `namespaces.${nsName} must be an object` };
  }

  let description: string | undefined;
  if (raw.description !== undefined) {
    if (typeof raw.description !== "string") {
      return { ok: false, error: `namespaces.${nsName}.description must be a string` };
    }
    description = raw.description;
  }

  let display: ToolDisplay | undefined;
  if (raw.display !== undefined) {
    if (!isToolDisplay(raw.display)) {
      return {
        ok: false,
        error: `namespaces.${nsName}.display must be ${TOOL_DISPLAY_VALUES_HINT}`,
      };
    }
    display = raw.display;
  }

  let tools: string[] | undefined;
  if (raw.tools !== undefined) {
    if (!Array.isArray(raw.tools) || !raw.tools.every((item) => typeof item === "string")) {
      return { ok: false, error: `namespaces.${nsName}.tools must be an array of strings` };
    }
    const trimmed = raw.tools.map((item) => item.trim());
    if (trimmed.some((item) => item === "")) {
      return {
        ok: false,
        error: `namespaces.${nsName}.tools must not contain empty patterns`,
      };
    }
    tools = trimmed;
  }

  return {
    ok: true,
    value: {
      ...(description !== undefined ? { description } : {}),
      ...(display !== undefined ? { display } : {}),
      ...(tools !== undefined ? { tools } : {}),
    },
  };
}

function validateToolDisplayConfig(
  pattern: string,
  raw: unknown,
): { ok: true; value: ToolDisplayConfig } | { ok: false; error: string } {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: `tools["${pattern}"] must be an object` };
  }
  if (!isToolDisplay(raw.display)) {
    return { ok: false, error: `tools["${pattern}"].display must be ${TOOL_DISPLAY_VALUES_HINT}` };
  }
  return { ok: true, value: { display: raw.display } };
}

export function parseCodemodeCatalogConfig(
  raw: unknown,
): { ok: true; config: CodemodeCatalogConfig } | { ok: false; error: string } {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "root value must be a JSON object" };
  }

  let defaultDisplay: ToolDisplay | undefined;
  if (raw.defaultDisplay !== undefined) {
    if (!isToolDisplay(raw.defaultDisplay)) {
      return { ok: false, error: `defaultDisplay must be ${TOOL_DISPLAY_VALUES_HINT}` };
    }
    defaultDisplay = raw.defaultDisplay;
  }

  let maxNamespaceToolNames = DEFAULT_MAX_NAMESPACE_TOOL_NAMES;
  if (raw.maxNamespaceToolNames !== undefined) {
    if (
      typeof raw.maxNamespaceToolNames !== "number" ||
      !Number.isInteger(raw.maxNamespaceToolNames) ||
      raw.maxNamespaceToolNames < 0
    ) {
      return { ok: false, error: "maxNamespaceToolNames must be a non-negative integer" };
    }
    maxNamespaceToolNames = raw.maxNamespaceToolNames;
  }

  const namespaces: Record<string, NamespaceConfig> = {};
  if (raw.namespaces !== undefined) {
    if (!isPlainRecord(raw.namespaces)) {
      return { ok: false, error: "namespaces must be an object" };
    }
    for (const [rawName, entry] of Object.entries(raw.namespaces)) {
      const name = rawName.trim();
      if (name === "") {
        return { ok: false, error: "namespaces keys must not be empty" };
      }
      const validated = validateNamespaceConfig(name, entry);
      if (!validated.ok) {
        return validated;
      }
      namespaces[name] = validated.value;
    }
  }

  const tools: Record<string, ToolDisplayConfig> = {};
  if (raw.tools !== undefined) {
    if (!isPlainRecord(raw.tools)) {
      return { ok: false, error: "tools must be an object" };
    }
    for (const [rawPattern, entry] of Object.entries(raw.tools)) {
      const pattern = rawPattern.trim();
      if (pattern === "") {
        return { ok: false, error: "tools keys must not be empty" };
      }
      const validated = validateToolDisplayConfig(pattern, entry);
      if (!validated.ok) {
        return validated;
      }
      tools[pattern] = validated.value;
    }
  }

  return {
    ok: true,
    config: {
      ...(defaultDisplay !== undefined ? { defaultDisplay } : {}),
      maxNamespaceToolNames,
      namespaces,
      tools,
    },
  };
}

function getDefaultCodemodeConfigPath(): string {
  return join(getAgentDir(), "codemode.json");
}

export function loadCodemodeCatalogConfig(
  configPath: string = getDefaultCodemodeConfigPath(),
): ConfigLoadResult {
  let rawText: string;
  try {
    rawText = readFileSync(configPath, "utf8");
  } catch (error) {
    if (isErrnoWithCode(error, "ENOENT")) {
      return { status: "absent", config: DEFAULT_CATALOG_CONFIG };
    }
    const message = error instanceof Error ? error.message : String(error);
    return { status: "invalid", path: configPath, error: message, config: DEFAULT_CATALOG_CONFIG };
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
      config: DEFAULT_CATALOG_CONFIG,
    };
  }

  const validated = parseCodemodeCatalogConfig(parsedJson);
  if (!validated.ok) {
    return {
      status: "invalid",
      path: configPath,
      error: validated.error,
      config: DEFAULT_CATALOG_CONFIG,
    };
  }

  return { status: "valid", path: configPath, config: validated.config };
}

export function matchesToolPattern(pattern: string, toolName: string): boolean {
  if (!pattern.includes("*")) {
    return pattern === toolName;
  }
  const regexSource = `^${pattern.replace(REGEX_SPECIAL_CHARS, "\\$&").replace(/\*/g, ".*")}$`;
  return new RegExp(regexSource).test(toolName);
}

export function comparePatternSpecificity(
  leftPattern: string,
  rightPattern: string,
  leftTieBreaker: string = leftPattern,
  rightTieBreaker: string = rightPattern,
): number {
  const leftExact = !leftPattern.includes("*");
  const rightExact = !rightPattern.includes("*");
  if (leftExact !== rightExact) {
    return leftExact ? -1 : 1;
  }

  const leftLiteralChars = leftPattern.replace(/\*/g, "").length;
  const rightLiteralChars = rightPattern.replace(/\*/g, "").length;
  if (leftLiteralChars !== rightLiteralChars) {
    return rightLiteralChars - leftLiteralChars;
  }

  return leftTieBreaker.localeCompare(rightTieBreaker);
}
