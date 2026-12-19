// Strict grammar-matched OpenAI internal citation/command markers only.
// Spacing cleanup runs strictly at the site of a removed marker so normal prose,
// code indentation, CLI flags (e.g. `-c .oxlintrc.json`), ZWJ emojis, and
// unrelated PUA glyphs (e.g. icon fonts) are never altered.
const SINGLE_PROTOCOL_TOKEN =
  "(?:\\uE200[\\w-]+(?:\\uE202[^\\uE201\\uE202\\n]*)*\\uE201|\\[wordlim:?\\s*\\d+\\]|\\[turn\\d+(?:search|fetch|view|academia|news|image)\\d+\\]|【\\d+(?::\\d+)?†[^】\\n]*】)";
const OPENAI_PROTOCOL_TOKEN_RE = new RegExp(
  `([ \\t]*)(?:${SINGLE_PROTOCOL_TOKEN}(?:[ \\t]*${SINGLE_PROTOCOL_TOKEN})*)([ \\t]*)`,
  "gi",
);
const OPENAI_PUA_SPAN_RE = /[\uE203\uE204]/g;
const INVISIBLE_JUNK_RE = /[\u200B\uFEFF\u2060\u00AD]/g;
const TRAILING_WHITESPACE_RE = /[ \t]+$/gm;
const EXCESS_BLANK_LINES_RE = /\n{3,}/g;
const CLOSING_PUNCT_RE = /^[,.;:!?。，；：！？)\]]/;
const INLINE_URL_RE = /https?:\/\/[^\s<>`"']+/gi;
const TRAILING_URL_PUNCT_RE = /[.,;:!?。，；：！？]$/;

// Unambiguous global tracking query parameters (derived from Brave query-filter.json & ClearURLs).
// Intentionally excludes functional params such as `ref` (e.g. GitHub/GitLab branch refs).
const TRACKING_QUERY_PARAMS = new Set([
  "__hsfp",
  "__hssc",
  "__hstc",
  "__s",
  "_bhlid",
  "_branch_match_id",
  "_branch_referrer",
  "_ga",
  "_gl",
  "_hsenc",
  "_hsmi",
  "_openstat",
  "dclid",
  "fb_action_ids",
  "fb_comment_id",
  "fbclid",
  "gbraid",
  "gclid",
  "hsctatracking",
  "irclickid",
  "mc_cid",
  "mc_eid",
  "mkt_tok",
  "msclkid",
  "mtm_cid",
  "pk_cid",
  "rb_clickid",
  "s_cid",
  "srsltid",
  "syclid",
  "trk",
  "ttclid",
  "twclid",
  "vero_conv",
  "vero_id",
  "wbraid",
  "wickedid",
  "yclid",
  "ymclid",
  "ysclid",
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

function isTrackingParam(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith("utm_") || TRACKING_QUERY_PARAMS.has(lower);
}

function countChar(text: string, target: string): number {
  let count = 0;
  for (const char of text) {
    if (char === target) {
      count += 1;
    }
  }
  return count;
}

function splitTrailingUrlPunctuation(rawMatch: string): { url: string; trailing: string } {
  let url = rawMatch;
  let trailing = "";

  while (url.length > 0) {
    if (TRAILING_URL_PUNCT_RE.test(url)) {
      trailing = `${url.slice(-1)}${trailing}`;
      url = url.slice(0, -1);
      continue;
    }
    if (url.endsWith(")") && countChar(url, ")") > countChar(url, "(")) {
      trailing = `)${trailing}`;
      url = url.slice(0, -1);
      continue;
    }
    if (url.endsWith("]") && countChar(url, "]") > countChar(url, "[")) {
      trailing = `]${trailing}`;
      url = url.slice(0, -1);
      continue;
    }
    break;
  }

  return { url, trailing };
}

function cleanInlineTrackingUrls(text: string): string {
  return text.replace(INLINE_URL_RE, (match: string) => {
    if (!match.includes("?")) {
      return match;
    }
    const { url, trailing } = splitTrailingUrlPunctuation(match);
    if (!url.includes("?")) {
      return match;
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return match;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return match;
    }
    const paramsToDelete: string[] = [];
    for (const param of parsed.searchParams.keys()) {
      if (isTrackingParam(param)) {
        paramsToDelete.push(param);
      }
    }
    if (paramsToDelete.length === 0) {
      return match;
    }
    for (const param of paramsToDelete) {
      parsed.searchParams.delete(param);
    }
    return `${parsed.toString()}${trailing}`;
  });
}

function stripProtocolTokens(text: string): string {
  return text.replace(
    OPENAI_PROTOCOL_TOKEN_RE,
    (match: string, before: string, after: string, offset: number, full: string) => {
      const atLineStart = offset === 0 || full[offset - 1] === "\n";
      const end = offset + match.length;
      const nextChar = full[end];
      const atLineEnd = nextChar === undefined || nextChar === "\n";

      if (atLineStart) {
        return before;
      }
      if (atLineEnd) {
        return "";
      }
      if (before.length > 0 && after.length > 0) {
        return " ";
      }
      if (before.length > 0 && CLOSING_PUNCT_RE.test(nextChar)) {
        return "";
      }
      return before || after;
    },
  );
}

export function sanitizeSearchText(raw: string): string {
  return cleanInlineTrackingUrls(stripProtocolTokens(raw.replace(/\r\n?/g, "\n")))
    .replace(OPENAI_PUA_SPAN_RE, "")
    .replace(INVISIBLE_JUNK_RE, "")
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
    if (isTrackingParam(param)) {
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
