import type { FetchConfig } from "./config.ts";

const MARKDOWN_FIRST_ACCEPT =
  "text/markdown, text/html;q=0.9, application/xhtml+xml;q=0.9, text/plain;q=0.8, */*;q=0.5";

const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

export type FetchedKind = "markdown" | "html" | "text";

export interface FetchedDocument {
  readonly url: string;
  readonly finalUrl: string;
  readonly status: number;
  readonly contentType: string;
  readonly kind: FetchedKind;
  readonly body: string;
}

export interface FetchDocumentOptions {
  readonly fetchFn?: typeof globalThis.fetch;
  readonly signal?: AbortSignal;
}

function isCloudflareChallenge(response: Response, body: string, isHtml: boolean): boolean {
  if (response.headers.get("cf-mitigated") === "challenge") {
    return true;
  }
  return (
    isHtml &&
    /<title>\s*Just a moment\.\.\.\s*<\/title>/i.test(body) &&
    body.includes("window._cf_chl_opt") &&
    body.includes("/cdn-cgi/challenge-platform/")
  );
}

function classifyMimeType(mimeType: string): FetchedKind | undefined {
  if (mimeType === "text/markdown" || mimeType === "text/x-markdown") {
    return "markdown";
  }
  if (mimeType === "text/html" || mimeType === "application/xhtml+xml") {
    return "html";
  }
  if (
    mimeType.startsWith("text/") ||
    mimeType === "application/json" ||
    mimeType === "application/xml" ||
    mimeType.endsWith("+json") ||
    mimeType.endsWith("+xml")
  ) {
    return "text";
  }
  return undefined;
}

async function readBodyWithByteLimit(response: Response, maxBytes: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.byteLength > maxBytes) {
      throw new Error(`Response exceeds maxBytes limit (${maxBytes} bytes)`);
    }
    return buffer;
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    // oxlint-disable-next-line no-await-in-loop -- streaming chunks sequentially to enforce byte cap before buffering
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      const value = next.value;
      if (!value) {
        continue;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        // oxlint-disable-next-line no-await-in-loop -- aborting the active stream immediately on byte-cap breach
        await reader.cancel();
        throw new Error(`Response exceeds maxBytes limit (${maxBytes} bytes)`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

function decodeText(bytes: Uint8Array, contentType: string): string {
  const charsetMatch = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType);
  const charset = charsetMatch?.[1]?.toLowerCase() ?? "utf-8";
  if (charset === "utf-8" || charset === "utf8") {
    return new TextDecoder("utf-8").decode(bytes);
  }
  try {
    return Reflect.construct(TextDecoder, [charset]).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

export function validateFetchUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Unsupported URL protocol "${parsed.protocol}". Only http and https are allowed.`,
    );
  }
  return parsed;
}

export async function fetchDocument(
  rawUrl: string,
  config: FetchConfig,
  options?: FetchDocumentOptions,
): Promise<FetchedDocument> {
  options?.signal?.throwIfAborted();
  const parsedUrl = validateFetchUrl(rawUrl);

  const timeoutSignal = AbortSignal.timeout(config.timeoutMs);
  const signal = options?.signal ? AbortSignal.any([timeoutSignal, options.signal]) : timeoutSignal;
  const fetchFn = options?.fetchFn ?? globalThis.fetch;

  const response = await fetchFn(parsedUrl.toString(), {
    method: "GET",
    redirect: "follow",
    headers: {
      Accept: MARKDOWN_FIRST_ACCEPT,
      "Accept-Language": "en-US,en;q=0.9",
      "User-Agent": BROWSER_USER_AGENT,
      "Upgrade-Insecure-Requests": "1",
    },
    signal,
  });

  if (!response.ok) {
    if (response.status === 403 || response.status === 503) {
      const cfHeader = response.headers.get("cf-mitigated");
      if (cfHeader === "challenge") {
        throw new Error(
          `Blocked by Cloudflare challenge (HTTP ${response.status}). Use ego-browser to read this page.`,
        );
      }
    }
    throw new Error(
      `HTTP ${response.status}${response.statusText ? `: ${response.statusText}` : ""}`,
    );
  }

  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredLength = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredLength) && declaredLength > config.maxBytes) {
      throw new Error(`Response exceeds maxBytes limit (${config.maxBytes} bytes)`);
    }
  }

  const contentType = response.headers.get("content-type") ?? "text/html";
  const mimeType = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  const kind = classifyMimeType(mimeType);
  if (!kind) {
    throw new Error(`Unsupported content type: ${mimeType || "unknown"}`);
  }

  const bytes = await readBodyWithByteLimit(response, config.maxBytes);
  const body = decodeText(bytes, contentType);

  if (isCloudflareChallenge(response, body, kind === "html")) {
    throw new Error("Blocked by Cloudflare challenge page. Use ego-browser to read this page.");
  }

  return {
    url: parsedUrl.toString(),
    finalUrl: response.url || parsedUrl.toString(),
    status: response.status,
    contentType: mimeType,
    kind,
    body,
  };
}
