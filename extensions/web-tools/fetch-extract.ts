import { Defuddle } from "defuddle/node";
import { parseHTML } from "linkedom";
import type { FetchedDocument, FetchedKind } from "./fetch-http.ts";

export const MIN_USEFUL_CONTENT_CHARS = 120;
const MAX_JS_SHELL_VISIBLE_CHARS = 500;
const MIN_JS_SHELL_SCRIPTS = 3;

const INLINE_DATA_IMAGE_MD_RE = /!\[([^\]]*)\]\(data:[^)\s]+\)/gi;
const INLINE_DATA_URI_RE =
  /data:[a-z0-9.+-]+\/[a-z0-9.+-]+(?:;[a-z0-9.=+-]+)*;base64,[a-z0-9+/=%]+/gi;
const INVISIBLE_JUNK_RE = /[\u200B\uFEFF\u2060\u00AD]/g;
const TRAILING_WHITESPACE_RE = /[ \t]+$/gm;
const EXCESS_BLANK_LINES_RE = /\n{3,}/g;
const YAML_FRONTMATTER_RE = /^---\n([\s\S]*?)\n---(?:\n|$)/;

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
    .replace(INVISIBLE_JUNK_RE, "")
    .replace(TRAILING_WHITESPACE_RE, "")
    .replace(EXCESS_BLANK_LINES_RE, "\n\n")
    .trim();
}

function stripSurroundingQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function extractFrontmatterTitle(markdown: string): string | undefined {
  const match = YAML_FRONTMATTER_RE.exec(markdown);
  const block = match?.[1];
  if (!block) {
    return undefined;
  }
  const titleMatch = /^title\s*:\s*(.+)$/im.exec(block);
  const rawTitle = titleMatch?.[1];
  if (!rawTitle) {
    return undefined;
  }
  const title = stripSurroundingQuotes(rawTitle);
  return title || undefined;
}

function extractHeadingTitle(markdown: string, url: string): string {
  const frontmatterTitle = extractFrontmatterTitle(markdown);
  if (frontmatterTitle) {
    return frontmatterTitle;
  }
  const bodyWithoutFrontmatter = markdown.replace(YAML_FRONTMATTER_RE, "");
  const match = /^#{1,2}\s+(.+)/m.exec(bodyWithoutFrontmatter);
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
      "Page appears to require JavaScript rendering (empty SPA shell). This page requires a browser.",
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
