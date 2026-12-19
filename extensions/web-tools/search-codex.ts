import { randomUUID } from "node:crypto";
import { arch as osArch, platform as osPlatform, release as osRelease } from "node:os";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { SearchConfig } from "./config.ts";
import {
  type CleanSearchResult,
  normalizeDomainEntry,
  sanitizeSearchResponse,
} from "./search-sanitize.ts";

const CODEX_ORIGINATOR = "codex_cli_rs";
const OPENAI_AUTH_CLAIM = "https://api.openai.com/auth";

const STRIPPED_UPSTREAM_HEADERS = new Set([
  "accept",
  "authorization",
  "chatgpt-account-id",
  "content-type",
  "conversation_id",
  "openai-beta",
  "originator",
  "session_id",
  "user-agent",
  "x-codex-beta-features",
  "x-codex-turn-state",
  "x-openai-internal-codex-responses-lite",
]);

export interface WebSearchInput {
  readonly queries: readonly string[];
  readonly recencyDays?: number;
  readonly domains?: readonly string[];
}

export interface ResolvedSearchTarget {
  readonly url: string;
  readonly modelId: string;
  readonly apiKey?: string;
  readonly accountId?: string;
  readonly headers: Readonly<Record<string, string>>;
}

export interface CodexEnvironment {
  readonly osType: string;
  readonly osVersion: string;
  readonly arch: string;
  readonly terminal: string;
}

export interface BuiltSearchRequest {
  readonly url: string;
  readonly method: "POST";
  readonly redirect: "error";
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Readonly<Record<string, unknown>>;
}

export interface ExecuteCodexSearchOptions {
  readonly fetchFn?: typeof globalThis.fetch;
  readonly createRequestId?: () => string;
  readonly env?: CodexEnvironment;
  readonly signal?: AbortSignal;
}

type SearchModelRegistry = Pick<ExtensionContext["modelRegistry"], "find" | "getApiKeyAndHeaders">;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mapOsType(nodePlatform: NodeJS.Platform): string {
  switch (nodePlatform) {
    case "darwin":
      return "Mac OS";
    case "linux":
      return "Linux";
    case "win32":
      return "Windows";
    default:
      return nodePlatform;
  }
}

function mapArch(nodeArch: string): string {
  switch (nodeArch) {
    case "x64":
      return "x86_64";
    case "arm64":
      return "aarch64";
    default:
      return nodeArch;
  }
}

function detectTerminalToken(): string {
  const rawProgram = process.env.TERM_PROGRAM?.trim();
  const rawVersion = process.env.TERM_PROGRAM_VERSION?.trim();
  if (rawProgram && rawProgram.toLowerCase() !== "tmux") {
    const cleanProgram = rawProgram.replace(/[^A-Za-z0-9._-]/g, "_");
    const cleanVersion = rawVersion ? rawVersion.replace(/[^A-Za-z0-9._-]/g, "_") : "";
    return cleanVersion ? `${cleanProgram}/${cleanVersion}` : cleanProgram;
  }
  const term = process.env.TERM?.trim();
  if (term) {
    return term.replace(/[^A-Za-z0-9._-]/g, "_");
  }
  return "unknown";
}

function getDefaultCodexEnvironment(): CodexEnvironment {
  return {
    osType: mapOsType(osPlatform()),
    osVersion: osRelease(),
    arch: mapArch(osArch()),
    terminal: detectTerminalToken(),
  };
}

export function buildCodexUserAgent(
  codexVersion: string,
  env: CodexEnvironment = getDefaultCodexEnvironment(),
): string {
  return `${CODEX_ORIGINATOR}/${codexVersion} (${env.osType} ${env.osVersion}; ${env.arch}) ${env.terminal}`;
}

export function extractChatGptAccountId(accessToken: string): string {
  const parts = accessToken.split(".");
  if (parts.length !== 3 || !parts[1]) {
    throw new Error("OpenAI Codex OAuth token is not a valid JWT");
  }
  const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(padded, "base64").toString("utf8"));
  } catch {
    throw new Error("Failed to decode OpenAI Codex OAuth JWT payload");
  }
  if (!isPlainRecord(payload)) {
    throw new Error("Invalid OpenAI Codex OAuth JWT payload");
  }
  const authClaim = payload[OPENAI_AUTH_CLAIM];
  if (!isPlainRecord(authClaim) || typeof authClaim.chatgpt_account_id !== "string") {
    throw new Error("OpenAI Codex OAuth token is missing chatgpt_account_id");
  }
  const accountId = authClaim.chatgpt_account_id.trim();
  if (!accountId) {
    throw new Error("OpenAI Codex OAuth token contains an empty chatgpt_account_id");
  }
  return accountId;
}

function tryExtractChatGptAccountId(accessToken: string | undefined): string | undefined {
  if (!accessToken) {
    return undefined;
  }
  try {
    return extractChatGptAccountId(accessToken);
  } catch {
    return undefined;
  }
}

export function resolveAlphaSearchUrl(baseUrl: string, api?: string): string {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl.trim());
  } catch {
    throw new Error(`Invalid search provider baseUrl: ${baseUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Unsupported search provider baseUrl protocol "${parsed.protocol}". Only http and https are allowed.`,
    );
  }

  const pathname = parsed.pathname.replace(/\/+$/, "");
  if (pathname.endsWith("/alpha/search")) {
    parsed.pathname = pathname;
    return parsed.toString();
  }
  if (pathname.endsWith("/responses")) {
    parsed.pathname = `${pathname.slice(0, -"/responses".length)}/alpha/search`;
    return parsed.toString();
  }
  if (pathname.endsWith("/chat/completions")) {
    parsed.pathname = `${pathname.slice(0, -"/chat/completions".length)}/alpha/search`;
    return parsed.toString();
  }

  const isCodexBackend =
    api === "openai-codex-responses" ||
    (parsed.hostname.toLowerCase() === "chatgpt.com" && pathname === "/backend-api");
  if (isCodexBackend) {
    parsed.pathname = pathname.endsWith("/codex")
      ? `${pathname}/alpha/search`
      : `${pathname}/codex/alpha/search`;
    return parsed.toString();
  }

  parsed.pathname = `${pathname || "/v1"}/alpha/search`;
  return parsed.toString();
}

function collectProviderHeaders(
  modelHeaders: Readonly<Record<string, string>> | undefined,
  authHeaders: Readonly<Record<string, string | null>> | undefined,
): Record<string, string> {
  const merged = new Map<string, { name: string; value: string }>();

  if (modelHeaders) {
    for (const [name, value] of Object.entries(modelHeaders)) {
      const lower = name.toLowerCase();
      if (!STRIPPED_UPSTREAM_HEADERS.has(lower)) {
        merged.set(lower, { name, value });
      }
    }
  }

  if (authHeaders) {
    for (const [name, value] of Object.entries(authHeaders)) {
      const lower = name.toLowerCase();
      if (STRIPPED_UPSTREAM_HEADERS.has(lower)) {
        continue;
      }
      if (value === null) {
        merged.delete(lower);
      } else {
        merged.set(lower, { name, value });
      }
    }
  }

  const result: Record<string, string> = {};
  for (const { name, value } of merged.values()) {
    result[name] = value;
  }
  return result;
}

export async function resolveSearchTarget(
  config: SearchConfig,
  modelRegistry: SearchModelRegistry,
): Promise<ResolvedSearchTarget> {
  if (!config.model) {
    throw new Error(
      'search.model is not configured. Set { "search": { "model": "provider/model-id" } } in ~/.pi/agent/web-tools.json.',
    );
  }

  const { provider, id } = config.model;
  const model = modelRegistry.find(provider, id);
  if (!model) {
    throw new Error(`Search model not found in pi registry: "${provider}/${id}"`);
  }

  const auth = await modelRegistry.getApiKeyAndHeaders(model);
  if (!auth.ok) {
    throw new Error(`Search model auth failed for "${provider}/${id}": ${auth.error}`);
  }

  const rawBaseUrl = auth.baseUrl ?? model.baseUrl;
  if (!rawBaseUrl) {
    throw new Error(`Search model "${provider}/${id}" has no baseUrl configured`);
  }

  const url = resolveAlphaSearchUrl(rawBaseUrl, model.api);
  const apiKey = auth.apiKey?.trim() || undefined;
  const isOfficialChatGptCodex = new URL(url).hostname.toLowerCase() === "chatgpt.com";

  let accountId: string | undefined;
  if (isOfficialChatGptCodex) {
    if (!apiKey) {
      throw new Error(
        `OpenAI Codex credentials not found for "${provider}/${id}". Run "pi auth login ${provider}" to sign in.`,
      );
    }
    accountId = extractChatGptAccountId(apiKey);
  } else if (model.api === "openai-codex-responses") {
    accountId = tryExtractChatGptAccountId(apiKey);
  }

  const headers = collectProviderHeaders(model.headers, auth.headers);

  return {
    url,
    modelId: model.id,
    ...(apiKey !== undefined ? { apiKey } : {}),
    ...(accountId !== undefined ? { accountId } : {}),
    headers,
  };
}

export function buildAlphaSearchRequest(
  input: WebSearchInput,
  config: SearchConfig,
  target: ResolvedSearchTarget,
  options?: {
    readonly requestId?: string;
    readonly env?: CodexEnvironment;
  },
): BuiltSearchRequest {
  const normalizedQueries = input.queries.map((q) => q.trim()).filter((q) => q.length > 0);
  if (normalizedQueries.length === 0) {
    throw new Error("queries must contain at least one non-empty query");
  }

  const normalizedDomains: string[] = [];
  if (input.domains) {
    for (const rawDomain of input.domains) {
      const domain = normalizeDomainEntry(rawDomain);
      if (domain && !normalizedDomains.includes(domain)) {
        normalizedDomains.push(domain);
      }
    }
  }

  const searchQueryItems: Array<Record<string, unknown>> = [];
  for (const q of normalizedQueries) {
    const item: Record<string, unknown> = { q };
    if (input.recencyDays !== undefined) {
      item.recency = input.recencyDays;
    }
    if (normalizedDomains.length > 0) {
      item.domains = normalizedDomains;
    }
    searchQueryItems.push(item);
  }

  const settings: Record<string, unknown> = {
    external_web_access: true,
    allowed_callers: ["direct"],
    ...(config.contextSize !== undefined ? { search_context_size: config.contextSize } : {}),
  };

  const body: Record<string, unknown> = {
    id: options?.requestId ?? randomUUID(),
    model: target.modelId,
    commands: {
      search_query: searchQueryItems,
    },
    settings,
    max_output_tokens: config.maxOutputTokens,
  };

  const headers: Record<string, string> = {
    ...target.headers,
    ...(target.apiKey !== undefined ? { Authorization: `Bearer ${target.apiKey}` } : {}),
    ...(target.accountId !== undefined ? { "chatgpt-account-id": target.accountId } : {}),
    originator: CODEX_ORIGINATOR,
    "User-Agent": buildCodexUserAgent(config.codexVersion, options?.env),
    "Content-Type": "application/json",
    Accept: "application/json",
  };

  return {
    url: target.url,
    method: "POST",
    redirect: "error",
    headers,
    body,
  };
}

function redactSecret(text: string, secret: string | undefined): string {
  if (!secret) {
    return text;
  }
  return text.split(secret).join("[REDACTED]");
}

export async function executeCodexSearch(
  input: WebSearchInput,
  config: SearchConfig,
  modelRegistry: SearchModelRegistry,
  options?: ExecuteCodexSearchOptions,
): Promise<CleanSearchResult> {
  options?.signal?.throwIfAborted();
  const target = await resolveSearchTarget(config, modelRegistry);
  const request = buildAlphaSearchRequest(input, config, target, {
    requestId: options?.createRequestId?.(),
    env: options?.env,
  });

  const timeoutSignal = AbortSignal.timeout(config.timeoutMs);
  const signal = options?.signal ? AbortSignal.any([timeoutSignal, options.signal]) : timeoutSignal;
  const fetchFn = options?.fetchFn ?? globalThis.fetch;

  let response: Response;
  try {
    response = await fetchFn(request.url, {
      method: request.method,
      redirect: request.redirect,
      headers: request.headers,
      body: JSON.stringify(request.body),
      signal,
    });
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    throw new Error(
      `OpenAI alpha/search request failed: ${redactSecret(rawMessage, target.apiKey)}`,
      { cause: error },
    );
  }

  const responseText = await response.text();
  if (!response.ok) {
    const snippet = redactSecret(responseText.slice(0, 400).trim(), target.apiKey);
    throw new Error(`OpenAI alpha/search HTTP ${response.status}${snippet ? `: ${snippet}` : ""}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(responseText);
  } catch {
    throw new Error("OpenAI alpha/search returned invalid JSON");
  }

  return sanitizeSearchResponse(parsed);
}
