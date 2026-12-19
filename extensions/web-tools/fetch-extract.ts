import { Defuddle } from "defuddle/node";
import { parseHTML } from "linkedom";
import type { FetchedDocument, FetchedKind } from "./fetch-http.ts";

const MIN_USEFUL_CONTENT_CHARS = 120;
const MAX_JS_SHELL_VISIBLE_CHARS = 500;
const MIN_JS_SHELL_SCRIPTS = 3;

const INLINE_DATA_IMAGE_MD_RE = /!\[([^\]]*)\]\(data:[^)\s]+\)/gi;
const INLINE_DATA_URI_RE =
  /data:[a-z0-9.+-]+\/[a-z0-9.+-]+(?:;[a-z0-9.=+-]+)*;base64,[a-z0-9+/=%]+/gi;
const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF\u2060\u00AD]/g;
const TRAILING_WHITESPACE_RE = /[ \t]+$/gm;
const EXCESS_BLANK_LINES_RE = /\n{3,}/g;

const EXECUTABLE_SCRIPT_MIME_TYPES = new Set([
  "application/ecmascript",
  "application/javascript",
  "application/x-ecmascript",
  "application/x-javascript",
  "text/ecmascript",
  "text/javascript",
  "text/javascript1.0",
  "text/javascript1.1",
  "text/javascript1.2",
  "text/javascript1.3",
  "text/javascript1.4",
  "text/javascript1.5",
  "text/jscript",
  "text/livescript",
  "text/x-ecmascript",
  "text/x-javascript",
]);

export interface ExtractedDocument {
  readonly url: string;
  readonly title: string;
  readonly source: FetchedKind;
  readonly markdown: string;
}

export interface TruncationResult {
  readonly markdown: string;
  readonly truncated: boolean;
  readonly totalChars: number;
}

function isExecutableScriptType(type: string | null): boolean {
  const mime = (type ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return mime === "" || mime === "module" || EXECUTABLE_SCRIPT_MIME_TYPES.has(mime);
}

function isLikelyJsRenderedHtml(html: string): boolean {
  const { document } = parseHTML(html);
  const scripts = [...document.querySelectorAll("script")];
  const executableScriptCount = scripts.filter((script) =>
    isExecutableScriptType(script.getAttribute("type")),
  ).length;

  for (const node of document.querySelectorAll("script, style, noscript, template")) {
    node.remove();
  }
  const visibleTextLen = (document.body?.textContent ?? "").replace(/\s+/g, " ").trim().length;
  return (
    visibleTextLen < MAX_JS_SHELL_VISIBLE_CHARS && executableScriptCount > MIN_JS_SHELL_SCRIPTS
  );
}

export function cleanMarkdown(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(INLINE_DATA_IMAGE_MD_RE, (_match, alt: string) =>
      alt.trim() ? `[${alt.trim()}]` : "",
    )
    .replace(INLINE_DATA_URI_RE, "")
    .replace(ZERO_WIDTH_RE, "")
    .replace(TRAILING_WHITESPACE_RE, "")
    .replace(EXCESS_BLANK_LINES_RE, "\n\n")
    .trim();
}

function extractHeadingTitle(markdown: string, url: string): string {
  const match = /^#{1,2}\s+(.+)/m.exec(markdown);
  const heading = match?.[1]?.replace(/\*+/g, "").trim();
  if (heading) {
    return heading;
  }
  try {
    const pathname = new URL(url).pathname;
    const segments = pathname.split("/");
    for (let index = segments.length - 1; index >= 0; index -= 1) {
      const segment = segments[index];
      if (segment) {
        return segment;
      }
    }
    return url;
  } catch {
    return url;
  }
}

export function truncateMarkdownSafely(markdown: string, maxChars: number): TruncationResult {
  const totalChars = markdown.length;
  if (totalChars <= maxChars) {
    return { markdown, truncated: false, totalChars };
  }

  let cutIndex = maxChars;
  const paragraphBreak = markdown.lastIndexOf("\n\n", maxChars);
  if (paragraphBreak > Math.floor(maxChars * 0.6)) {
    cutIndex = paragraphBreak;
  } else {
    const lineBreak = markdown.lastIndexOf("\n", maxChars);
    if (lineBreak > Math.floor(maxChars * 0.75)) {
      cutIndex = lineBreak;
    }
  }

  let sliced = markdown.slice(0, cutIndex).trimEnd();

  // Close any unclosed fenced code block so downstream Markdown rendering stays valid.
  const fenceMatches = sliced.match(/^```/gm);
  if (fenceMatches && fenceMatches.length % 2 === 1) {
    sliced = `${sliced}\n${"```"}`;
  }

  return {
    markdown: `${sliced}\n\n[truncated: returned ${sliced.length} of ${totalChars} chars]`,
    truncated: true,
    totalChars,
  };
}

export async function extractMarkdownDocument(doc: FetchedDocument): Promise<ExtractedDocument> {
  if (doc.kind === "markdown" || doc.kind === "text") {
    const markdown = cleanMarkdown(doc.body);
    return {
      url: doc.finalUrl,
      title: extractHeadingTitle(markdown, doc.finalUrl),
      source: doc.kind,
      markdown,
    };
  }

  const parsed = parseHTML(doc.body);
  const documentTitle = parsed.document.title?.trim() ?? "";

  const result = await Defuddle(doc.body, doc.finalUrl, {
    markdown: true,
    useAsync: false,
  });

  const markdown = cleanMarkdown(result.content ?? "");
  if (markdown.length < MIN_USEFUL_CONTENT_CHARS && isLikelyJsRenderedHtml(doc.body)) {
    throw new Error(
      "Page appears to require JavaScript rendering (empty SPA shell). Use ego-browser to read this page.",
    );
  }
  if (!markdown) {
    throw new Error("Could not extract readable Markdown content from HTML page.");
  }

  const title =
    result.title?.trim() || documentTitle || extractHeadingTitle(markdown, doc.finalUrl);
  return {
    url: doc.finalUrl,
    title,
    source: "html",
    markdown,
  };
}
