import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { FetchConfig } from "./config.ts";

const MARKDOWN_FIRST_ACCEPT =
  "text/markdown, text/html;q=0.9, application/xhtml+xml;q=0.9, text/plain;q=0.8, */*;q=0.5";

const HTML_FIRST_ACCEPT = "text/html, application/xhtml+xml;q=0.9, text/plain;q=0.8, */*;q=0.5";

const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export type FetchedKind = "markdown" | "html" | "text";

export interface FetchedDocument {
  readonly url: string;
  readonly finalUrl: string;
  readonly status: number;
  readonly contentType: string;
  readonly kind: FetchedKind;
  readonly body: string;
}

interface LookupAddress {
  readonly address: string;
  readonly family: number;
}

export type LookupFn = (hostname: string) => Promise<readonly LookupAddress[]>;

export interface FetchDocumentOptions {
  readonly fetchFn?: typeof globalThis.fetch;
  readonly lookupFn?: LookupFn;
  readonly preferMarkdown?: boolean;
  readonly signal?: AbortSignal;
}

function defaultLookup(hostname: string): Promise<readonly LookupAddress[]> {
  return dnsLookup(hostname, { all: true, verbatim: true });
}

function stripIpv6Brackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const octets = ip.split(".").map((part) => Number.parseInt(part, 10));
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const a = octets[0] ?? 0;
  const b = octets[1] ?? 0;
  return (
    a === 0 || // 0.0.0.0/8
    a === 10 || // 10.0.0.0/8
    a === 127 || // 127.0.0.0/8
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 (CGNAT)
    (a === 169 && b === 254) || // 169.254.0.0/16 (link-local & cloud metadata)
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12
    (a === 192 && b === 168) || // 192.168.0.0/16
    a >= 224 // multicast, reserved, broadcast
  );
}

function extractMappedIpv4(normalizedIpv6: string): string | undefined {
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(normalizedIpv6);
  if (dotted?.[1]) {
    return dotted[1];
  }
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(normalizedIpv6);
  if (hex?.[1] && hex[2]) {
    const hi = Number.parseInt(hex[1], 16);
    const lo = Number.parseInt(hex[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return undefined;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const cleaned = stripIpv6Brackets(rawIp.trim().toLowerCase()).split("%", 1)[0] ?? "";
  const ipVersion = isIP(cleaned);
  if (ipVersion === 4) {
    return isPrivateOrReservedIpv4(cleaned);
  }
  if (ipVersion !== 6) {
    return true;
  }

  const mappedIpv4 = extractMappedIpv4(cleaned);
  if (mappedIpv4) {
    return isPrivateOrReservedIpv4(mappedIpv4);
  }

  if (cleaned === "::" || cleaned === "::1" || /^0+(?::0+)*$/.test(cleaned)) {
    return true;
  }
  const firstSegment = cleaned.split(":", 1)[0] ?? "";
  const firstHextet = firstSegment ? Number.parseInt(firstSegment, 16) : 0;
  return (
    (firstHextet & 0xfe00) === 0xfc00 || // fc00::/7 (unique local)
    (firstHextet & 0xffc0) === 0xfe80 || // fe80::/10 (link-local)
    (firstHextet & 0xff00) === 0xff00 // ff00::/8 (multicast)
  );
}

function isBlockedLocalHostname(hostname: string): boolean {
  const normalized = stripIpv6Brackets(hostname.toLowerCase()).replace(/\.+$/, "");
  return (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal")
  );
}

async function assertPublicTarget(
  url: URL,
  allowPrivateNetwork: boolean,
  lookupFn: LookupFn,
): Promise<void> {
  if (allowPrivateNetwork) {
    return;
  }

  const rawHost = stripIpv6Brackets(url.hostname.toLowerCase()).replace(/\.+$/, "");
  if (!rawHost || isBlockedLocalHostname(rawHost)) {
    throw new Error(`Blocked local or private network host: ${url.hostname}`);
  }

  if (isIP(rawHost) !== 0) {
    if (isPrivateOrReservedIp(rawHost)) {
      throw new Error(`Blocked private or reserved IP address: ${url.hostname}`);
    }
    return;
  }

  let addresses: readonly LookupAddress[];
  try {
    addresses = await lookupFn(rawHost);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to resolve host "${url.hostname}": ${message}`, { cause: error });
  }

  if (addresses.length === 0) {
    throw new Error(`Host "${url.hostname}" resolved to no IP addresses`);
  }

  for (const entry of addresses) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new Error(
        `Blocked host "${url.hostname}" resolving to private or reserved IP ${entry.address}`,
      );
    }
  }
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
  const initialUrl = validateFetchUrl(rawUrl);

  const timeoutSignal = AbortSignal.timeout(config.timeoutMs);
  const signal = options?.signal ? AbortSignal.any([timeoutSignal, options.signal]) : timeoutSignal;
  const fetchFn = options?.fetchFn ?? globalThis.fetch;
  const lookupFn = options?.lookupFn ?? defaultLookup;
  const acceptHeader =
    options?.preferMarkdown === false ? HTML_FIRST_ACCEPT : MARKDOWN_FIRST_ACCEPT;

  let currentUrl = initialUrl;
  let response: Response | undefined;

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    // oxlint-disable-next-line no-await-in-loop -- validating and following each redirect hop sequentially
    await assertPublicTarget(currentUrl, config.allowPrivateNetwork, lookupFn);

    // oxlint-disable-next-line no-await-in-loop -- sequential redirect resolution
    const hopResponse = await fetchFn(currentUrl.toString(), {
      method: "GET",
      redirect: "manual",
      headers: {
        Accept: acceptHeader,
        "Accept-Language": "en-US,en;q=0.9",
        "User-Agent": BROWSER_USER_AGENT,
        "Upgrade-Insecure-Requests": "1",
      },
      signal,
    });

    if (REDIRECT_STATUSES.has(hopResponse.status)) {
      const location = hopResponse.headers.get("location");
      // oxlint-disable-next-line no-await-in-loop -- releasing unused redirect body before next hop
      await hopResponse.body?.cancel();
      if (!location) {
        throw new Error(`Redirect HTTP ${hopResponse.status} missing Location header`);
      }
      if (redirects === MAX_REDIRECTS) {
        throw new Error(`Too many redirects (exceeded limit of ${MAX_REDIRECTS})`);
      }
      currentUrl = validateFetchUrl(new URL(location, currentUrl).toString());
      continue;
    }

    response = hopResponse;
    break;
  }

  if (!response) {
    throw new Error("Failed to obtain HTTP response");
  }

  if (!response.ok) {
    if (response.status === 403 || response.status === 503) {
      const cfHeader = response.headers.get("cf-mitigated");
      if (cfHeader === "challenge") {
        throw new Error(
          `Blocked by Cloudflare challenge (HTTP ${response.status}). This page requires a browser.`,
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
    throw new Error("Blocked by Cloudflare challenge page. This page requires a browser.");
  }

  return {
    url: initialUrl.toString(),
    finalUrl: response.url || currentUrl.toString(),
    status: response.status,
    contentType: mimeType,
    kind,
    body,
  };
}
