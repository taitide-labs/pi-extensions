import { randomUUID } from "node:crypto";
import { arch as osArch, platform as osPlatform, release as osRelease } from "node:os";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { SearchConfig } from "./config.ts";
import {
  type CleanSearchResult,
  normalizeDomainEntry,
  sanitizeSearchResponse,
} from "./search-sanitize.ts";

const CODEX_ALPHA_SEARCH_URL = "https://chatgpt.com/backend-api/codex/alpha/search";
const CODEX_ORIGINATOR = "codex_cli_rs";
const OPENAI_AUTH_CLAIM = "https://api.openai.com/auth";

type SearchDepth = "low" | "medium" | "high";

export interface WebSearchInput {
  readonly queries: readonly string[];
  readonly prompt?: string;
  readonly recencyDays?: number;
  readonly domains?: readonly string[];
  readonly depth?: SearchDepth;
}

export interface CodexCredentials {
  readonly accessToken: string;
  readonly accountId: string;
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

export async function resolveCodexCredentials(
  modelRegistry: Pick<ExtensionContext["modelRegistry"], "getProviderAuth">,
): Promise<CodexCredentials> {
  const authResult = await modelRegistry.getProviderAuth("openai-codex");
  const accessToken = authResult?.auth.apiKey?.trim();
  if (!accessToken) {
    throw new Error(
      'OpenAI Codex credentials not found. Run "pi auth login openai-codex" to sign in.',
    );
  }
  const accountId = extractChatGptAccountId(accessToken);
  return { accessToken, accountId };
}

export function buildAlphaSearchRequest(
  input: WebSearchInput,
  config: SearchConfig,
  credentials: CodexCredentials,
  options?: {
    readonly requestId?: string;
    readonly env?: CodexEnvironment;
  },
): BuiltSearchRequest {
  if (!config.model) {
    throw new Error(
      'search.model is not configured. Set { "search": { "model": "<model-slug>" } } in ~/.pi/agent/web-tools.json.',
    );
  }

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

  const trimmedPrompt = input.prompt?.trim();
  const settings: Record<string, unknown> = {
    external_web_access: true,
    allowed_callers: ["direct"],
    ...(input.depth !== undefined ? { search_context_size: input.depth } : {}),
  };

  const body: Record<string, unknown> = {
    id: options?.requestId ?? randomUUID(),
    model: config.model,
    ...(trimmedPrompt ? { input: trimmedPrompt } : {}),
    commands: {
      search_query: searchQueryItems,
    },
    settings,
    max_output_tokens: config.maxOutputTokens,
  };

  const headers: Record<string, string> = {
    Authorization: `Bearer ${credentials.accessToken}`,
    "chatgpt-account-id": credentials.accountId,
    originator: CODEX_ORIGINATOR,
    "User-Agent": buildCodexUserAgent(config.codexVersion, options?.env),
    "Content-Type": "application/json",
    Accept: "application/json",
  };

  return {
    url: CODEX_ALPHA_SEARCH_URL,
    method: "POST",
    redirect: "error",
    headers,
    body,
  };
}

function redactSecret(text: string, secret: string): string {
  if (!secret) {
    return text;
  }
  return text.split(secret).join("[REDACTED]");
}

export async function executeCodexSearch(
  input: WebSearchInput,
  config: SearchConfig,
  modelRegistry: Pick<ExtensionContext["modelRegistry"], "getProviderAuth">,
  options?: ExecuteCodexSearchOptions,
): Promise<CleanSearchResult> {
  options?.signal?.throwIfAborted();
  const credentials = await resolveCodexCredentials(modelRegistry);
  const request = buildAlphaSearchRequest(input, config, credentials, {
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
      `OpenAI alpha/search request failed: ${redactSecret(rawMessage, credentials.accessToken)}`,
      { cause: error },
    );
  }

  const responseText = await response.text();
  if (!response.ok) {
    const snippet = redactSecret(responseText.slice(0, 400).trim(), credentials.accessToken);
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
