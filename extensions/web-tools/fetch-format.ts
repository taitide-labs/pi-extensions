import type { TextContent } from "@earendil-works/pi-ai";
import type { ExtractedDocument } from "./fetch-extract.ts";

export function buildFetchContentBlocks(
  doc: ExtractedDocument,
  bodyMarkdown: string,
): TextContent[] {
  const header = `url: ${doc.url}\ntitle: ${doc.title}`;
  return [{ type: "text", text: `${header}\n\n${bodyMarkdown}` }];
}
