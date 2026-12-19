import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

type SearchContextSize = "low" | "medium" | "high";

export interface SearchModelRef {
  readonly provider: string;
  readonly id: string;
}

export interface SearchConfig {
  readonly model?: SearchModelRef;
  readonly contextSize?: SearchContextSize;
  readonly maxOutputTokens: number;
  readonly timeoutMs: number;
  readonly codexVersion: string;
}

export interface FetchConfig {
  readonly timeoutMs: number;
  readonly maxBytes: number;
  readonly allowPrivateNetwork: boolean;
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
    maxOutputTokens: 10_000,
    timeoutMs: 60_000,
    codexVersion: "0.179.0",
  },
  fetch: {
    timeoutMs: 15_000,
    maxBytes: 5 * 1024 * 1024,
    allowPrivateNetwork: false,
  },
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isErrnoWithCode(error: unknown, code: string): boolean {
  return isPlainRecord(error) && error.code === code;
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

function isSearchContextSize(value: unknown): value is SearchContextSize {
  return value === "low" || value === "medium" || value === "high";
}

function parseSearchContextSize(
  value: unknown,
  field: string,
): { ok: true; value: SearchContextSize | undefined } | { ok: false; error: string } {
  if (value === undefined) {
    return { ok: true, value: undefined };
  }
  if (!isSearchContextSize(value)) {
    return { ok: false, error: `${field} must be "low", "medium", or "high"` };
  }
  return { ok: true, value };
}

export function parseSearchModelRef(
  value: unknown,
  field: string,
): { ok: true; value: SearchModelRef | undefined } | { ok: false; error: string } {
  if (value === undefined) {
    return { ok: true, value: undefined };
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    return { ok: false, error: `${field} must use "provider/model-id" format` };
  }
  const trimmed = value.trim();
  const slashIndex = trimmed.indexOf("/");
  if (slashIndex <= 0 || slashIndex >= trimmed.length - 1) {
    return { ok: false, error: `${field} must use "provider/model-id" format` };
  }
  const provider = trimmed.slice(0, slashIndex).trim();
  const id = trimmed.slice(slashIndex + 1).trim();
  if (!provider || !id || /\s/.test(provider)) {
    return { ok: false, error: `${field} must use "provider/model-id" format` };
  }
  return { ok: true, value: { provider, id } };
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

function parseSearchConfig(
  raw: unknown,
): { ok: true; value: SearchConfig } | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true, value: DEFAULT_WEB_TOOLS_CONFIG.search };
  }
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "search must be an object" };
  }

  const model = parseSearchModelRef(raw.model, "search.model");
  if (!model.ok) {
    return model;
  }

  const contextSize = parseSearchContextSize(raw.contextSize, "search.contextSize");
  if (!contextSize.ok) {
    return contextSize;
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

  return {
    ok: true,
    value: {
      ...(model.value !== undefined ? { model: model.value } : {}),
      ...(contextSize.value !== undefined ? { contextSize: contextSize.value } : {}),
      maxOutputTokens: maxOutputTokens.value,
      timeoutMs: timeoutMs.value,
      codexVersion: codexVersion.value ?? DEFAULT_WEB_TOOLS_CONFIG.search.codexVersion,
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

  const allowPrivateNetwork = parseBoolean(
    raw.allowPrivateNetwork,
    "fetch.allowPrivateNetwork",
    DEFAULT_WEB_TOOLS_CONFIG.fetch.allowPrivateNetwork,
  );
  if (!allowPrivateNetwork.ok) {
    return allowPrivateNetwork;
  }

  return {
    ok: true,
    value: {
      timeoutMs: timeoutMs.value,
      maxBytes: maxBytes.value,
      allowPrivateNetwork: allowPrivateNetwork.value,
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
