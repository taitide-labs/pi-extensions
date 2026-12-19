import type { TextContent } from "@earendil-works/pi-ai";
import type { CleanSearchResult } from "./search-sanitize.ts";

const SUMMARY_SNIPPET_WITH_OUTPUT_CHARS = 300;
const SUMMARY_SNIPPET_WITHOUT_OUTPUT_CHARS = 800;

function formatSourceLinks(result: CleanSearchResult, includeSnippet: boolean): string {
  if (result.items.length === 0) {
    return "";
  }
  return result.items
    .map((item, index) => {
      const header = `${index + 1}. [${item.title}](${item.url})${item.publishedAt ? ` (${item.publishedAt})` : ""}`;
      return includeSnippet && item.snippet ? `${header}\n   ${item.snippet}` : header;
    })
    .join("\n\n");
}

export function buildSearchContentBlocks(
  result: CleanSearchResult,
  summaryMarkdown?: string,
): TextContent[] {
  if (summaryMarkdown) {
    return [{ type: "text", text: summaryMarkdown }];
  }

  const parts: string[] = [];
  if (result.output) {
    parts.push(result.output);
  }

  const sourcesMarkdown = formatSourceLinks(result, !result.output);
  if (sourcesMarkdown) {
    parts.push(parts.length > 0 ? `## Sources\n\n${sourcesMarkdown}` : sourcesMarkdown);
  }

  if (parts.length === 0) {
    return [{ type: "text", text: "No search results returned." }];
  }

  return [{ type: "text", text: parts.join("\n\n") }];
}

export function buildSearchSummaryInput(result: CleanSearchResult): string {
  const parts: string[] = [];
  if (result.output) {
    parts.push(`## Raw Search Output\n\n${result.output}`);
  }
  if (result.items.length > 0) {
    const snippetLimit = result.output
      ? SUMMARY_SNIPPET_WITH_OUTPUT_CHARS
      : SUMMARY_SNIPPET_WITHOUT_OUTPUT_CHARS;
    const sources = result.items
      .map((item, index) => {
        const header = `${index + 1}. ${item.title} — ${item.url}${item.publishedAt ? ` (${item.publishedAt})` : ""}`;
        if (!item.snippet) {
          return header;
        }
        const snippet =
          item.snippet.length <= snippetLimit
            ? item.snippet
            : `${item.snippet.slice(0, snippetLimit - 1)}…`;
        return `${header}\n   ${snippet}`;
      })
      .join("\n\n");
    parts.push(`## Sources\n\n${sources}`);
  }
  return parts.join("\n\n");
}
