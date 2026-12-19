import type { CleanSearchResult } from "./search-sanitize.ts";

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

export function formatSearchMarkdown(result: CleanSearchResult): string {
  const parts: string[] = [];
  if (result.output) {
    parts.push(result.output);
  }

  const sourcesMarkdown = formatSourceLinks(result, !result.output);
  if (sourcesMarkdown) {
    parts.push(parts.length > 0 ? `## Sources\n\n${sourcesMarkdown}` : sourcesMarkdown);
  }

  if (parts.length === 0) {
    return "No search results returned.";
  }

  return parts.join("\n\n");
}
