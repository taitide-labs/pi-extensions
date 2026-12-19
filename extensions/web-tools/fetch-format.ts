import type { TextContent } from "@earendil-works/pi-ai";
import type { ExtractedDocument } from "./fetch-extract.ts";

export interface FetchFormatMeta {
  readonly truncated: boolean;
  readonly totalChars: number;
  readonly summaryModel?: string;
}

export function buildFetchContentBlocks(
  doc: ExtractedDocument,
  bodyMarkdown: string,
  meta: FetchFormatMeta,
): TextContent[] {
  const headerLines = [
    `url: ${doc.url}`,
    `title: ${doc.title}`,
    `source: ${doc.source}`,
    `totalChars: ${meta.totalChars}`,
    `truncated: ${String(meta.truncated)}`,
    ...(meta.summaryModel ? [`summarizedBy: ${meta.summaryModel}`] : []),
  ];

  return [
    { type: "text", text: headerLines.join("\n") },
    { type: "text", text: bodyMarkdown },
  ];
}
