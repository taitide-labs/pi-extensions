const PUA_COMMAND_BLOCK_RE = /\uE200[^\uE201]*\uE201/g;
const PUA_CHAR_RE = /[\uE000-\uF8FF]/g;
const CJK_CITATION_RE = /【\d+(?::\d+)?†[^】]*】/g;
const WORDLIM_TAG_RE = /\[wordlim:?\s*\d+\]/gi;
const TURN_REF_ID_RE = /\[?turn\d+(?:search|fetch|view|academia|news|image)\d+\]?/g;
const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF\u2060\u00AD]/g;
const TRAILING_WHITESPACE_RE = /[ \t]+$/gm;
const EXCESS_BLANK_LINES_RE = /\n{3,}/g;
const SPACE_BEFORE_PUNCT_RE = /[ \t]+([,.;:!?。，；：！？])/g;
const LEADING_SPACE_AFTER_NL_RE = /\n[ \t]+(?=\S)/g;

const TRACKING_QUERY_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "fbclid",
  "gclid",
]);

interface CleanSearchItem {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly publishedAt?: string;
}

export interface CleanSearchResult {
  readonly items: readonly CleanSearchItem[];
  readonly output: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function sanitizeSearchText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(PUA_COMMAND_BLOCK_RE, "")
    .replace(PUA_CHAR_RE, "")
    .replace(CJK_CITATION_RE, "")
    .replace(WORDLIM_TAG_RE, "")
    .replace(TURN_REF_ID_RE, "")
    .replace(ZERO_WIDTH_RE, "")
    .replace(SPACE_BEFORE_PUNCT_RE, "$1")
    .replace(/([^\S\n]){2,}/g, " ")
    .replace(LEADING_SPACE_AFTER_NL_RE, "\n")
    .replace(TRAILING_WHITESPACE_RE, "")
    .replace(EXCESS_BLANK_LINES_RE, "\n\n")
    .trim();
}

export function cleanSearchUrl(rawUrl: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return undefined;
  }
  const paramsToDelete: string[] = [];
  for (const param of parsed.searchParams.keys()) {
    if (TRACKING_QUERY_PARAMS.has(param.toLowerCase())) {
      paramsToDelete.push(param);
    }
  }
  for (const param of paramsToDelete) {
    parsed.searchParams.delete(param);
  }
  return parsed.toString();
}

export function normalizeDomainEntry(raw: string): string | undefined {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) {
    return undefined;
  }
  const withoutScheme = trimmed.replace(/^https?:\/\//, "");
  const host = withoutScheme
    .split(/[/?#]/, 1)[0]
    ?.replace(/:\d+$/, "")
    .replace(/^\.+|\.+$/g, "");
  if (!host || !host.includes(".") || /\s/.test(host)) {
    return undefined;
  }
  return host;
}

export function sanitizeSearchResponse(raw: unknown): CleanSearchResult {
  if (!isPlainRecord(raw)) {
    throw new Error("OpenAI alpha/search returned an invalid JSON object");
  }

  const output = typeof raw.output === "string" ? sanitizeSearchText(raw.output) : "";
  const items: CleanSearchItem[] = [];
  const seenUrls = new Set<string>();

  if (Array.isArray(raw.results)) {
    for (const entry of raw.results) {
      if (!isPlainRecord(entry) || typeof entry.url !== "string") {
        continue;
      }
      if (typeof entry.type === "string" && entry.type !== "text_result") {
        continue;
      }
      const url = cleanSearchUrl(entry.url);
      if (!url || seenUrls.has(url)) {
        continue;
      }
      seenUrls.add(url);

      const rawTitle = typeof entry.title === "string" ? sanitizeSearchText(entry.title) : "";
      const rawSnippet = typeof entry.snippet === "string" ? sanitizeSearchText(entry.snippet) : "";
      const publishedAt =
        typeof entry.published_at === "string" && entry.published_at.trim().length > 0
          ? entry.published_at.trim()
          : typeof entry.publishedAt === "string" && entry.publishedAt.trim().length > 0
            ? entry.publishedAt.trim()
            : undefined;

      items.push({
        title: rawTitle || url,
        url,
        snippet: rawSnippet,
        ...(publishedAt !== undefined ? { publishedAt } : {}),
      });
    }
  }

  if (!output && items.length === 0) {
    throw new Error("OpenAI alpha/search returned neither output text nor results");
  }

  return { items, output };
}
