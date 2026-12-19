import type { TextContent } from "@earendil-works/pi-ai";
import type { CleanSearchResult } from "./search-sanitize.ts";

function formatSearchItemsMarkdown(result: CleanSearchResult): string {
  if (result.items.length === 0) {
    return "";
  }
  return result.items
    .map((item, index) => {
      const header = `${index + 1}. [${item.title}](${item.url})${item.publishedAt ? ` (${item.publishedAt})` : ""}`;
      return item.snippet ? `${header}\n   ${item.snippet}` : header;
    })
    .join("\n\n");
}

export function buildSearchContentBlocks(
  result: CleanSearchResult,
  summaryMarkdown?: string,
): TextContent[] {
  const blocks: TextContent[] = [];

  if (summaryMarkdown) {
    blocks.push({ type: "text", text: summaryMarkdown });
  } else if (result.output) {
    blocks.push({ type: "text", text: result.output });
  }

  const sourcesMarkdown = formatSearchItemsMarkdown(result);
  if (sourcesMarkdown) {
    blocks.push({
      type: "text",
      text: blocks.length > 0 ? `## Sources\n\n${sourcesMarkdown}` : sourcesMarkdown,
    });
  }

  if (blocks.length === 0) {
    blocks.push({ type: "text", text: "No search results returned." });
  }

  return blocks;
}

export function buildSearchSummaryInput(result: CleanSearchResult): string {
  const parts: string[] = [];
  if (result.output) {
    parts.push(`## Raw Search Output\n\n${result.output}`);
  }
  const sources = formatSearchItemsMarkdown(result);
  if (sources) {
    parts.push(`## Sources\n\n${sources}`);
  }
  return parts.join("\n\n");
}
