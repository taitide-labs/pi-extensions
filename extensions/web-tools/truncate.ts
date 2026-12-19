import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  formatSize,
  truncateHead,
} from "@earendil-works/pi-coding-agent";

const CODE_FENCE_RE = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/;

export interface TruncationResult {
  readonly markdown: string;
  readonly truncated: boolean;
  readonly truncatedBy: "lines" | "bytes" | null;
  readonly totalLines: number;
  readonly totalBytes: number;
  readonly outputLines: number;
  readonly outputBytes: number;
  readonly fullOutputPath?: string;
}

export interface TruncateMarkdownOptions {
  readonly maxLines?: number;
  readonly maxBytes?: number;
  readonly filePrefix?: string;
  readonly writeFullOutput?: (content: string, prefix: string) => string;
}

function findUnclosedCodeFence(markdown: string): string | undefined {
  let openChar: string | undefined;
  let openLength = 0;

  for (const line of markdown.split("\n")) {
    const match = CODE_FENCE_RE.exec(line);
    if (!match) {
      continue;
    }
    const marker = match[1];
    const info = match[2] ?? "";
    if (!marker) {
      continue;
    }
    const char = marker[0];
    if (!char) {
      continue;
    }
    if (openChar === undefined) {
      // Backtick info strings cannot contain backticks per CommonMark.
      if (char === "`" && info.includes("`")) {
        continue;
      }
      openChar = char;
      openLength = marker.length;
    } else if (char === openChar && marker.length >= openLength && info.trim().length === 0) {
      openChar = undefined;
      openLength = 0;
    }
  }

  return openChar !== undefined ? openChar.repeat(openLength) : undefined;
}

function sliceUtf8Prefix(text: string, maxBytes: number): string {
  let bytes = 0;
  let endIndex = 0;
  for (const char of text) {
    const charBytes = Buffer.byteLength(char, "utf8");
    if (bytes + charBytes > maxBytes) {
      break;
    }
    bytes += charBytes;
    endIndex += char.length;
  }
  return text.slice(0, endIndex);
}

export function writeFullMarkdownTempFile(
  content: string,
  prefix: string = "pi-web-output",
): string {
  const filePath = join(tmpdir(), `${prefix}-${randomUUID()}.md`);
  writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600 });
  return filePath;
}

export function truncateMarkdownSafely(
  markdown: string,
  options?: TruncateMarkdownOptions,
): TruncationResult {
  const maxLines = options?.maxLines ?? DEFAULT_MAX_LINES;
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_BYTES;
  const truncation = truncateHead(markdown, { maxLines, maxBytes });

  if (!truncation.truncated) {
    return {
      markdown,
      truncated: false,
      truncatedBy: null,
      totalLines: truncation.totalLines,
      totalBytes: truncation.totalBytes,
      outputLines: truncation.outputLines,
      outputBytes: truncation.outputBytes,
    };
  }

  const filePrefix = options?.filePrefix ?? "pi-web-output";
  const writeFull = options?.writeFullOutput ?? writeFullMarkdownTempFile;
  const fullOutputPath = writeFull(markdown, filePrefix);

  if (truncation.firstLineExceedsLimit) {
    const preview = sliceUtf8Prefix(markdown, maxBytes).trimEnd();
    const previewBytes = Buffer.byteLength(preview, "utf8");
    return {
      markdown: `${preview}\n\n[Line 1 exceeds ${formatSize(maxBytes)} limit; showing prefix (${formatSize(previewBytes)} of ${formatSize(truncation.totalBytes)}). Full output: ${fullOutputPath}]`,
      truncated: true,
      truncatedBy: "bytes",
      totalLines: truncation.totalLines,
      totalBytes: truncation.totalBytes,
      outputLines: preview.length > 0 ? 1 : 0,
      outputBytes: previewBytes,
      fullOutputPath,
    };
  }

  let sliced = truncation.content.trimEnd();
  const closingFence = findUnclosedCodeFence(sliced);
  if (closingFence) {
    sliced = `${sliced}\n${closingFence}`;
  }

  const limitNote = truncation.truncatedBy === "bytes" ? ` (${formatSize(maxBytes)} limit)` : "";

  return {
    markdown: `${sliced}\n\n[Showing lines 1-${truncation.outputLines} of ${truncation.totalLines}${limitNote}. Full output: ${fullOutputPath}]`,
    truncated: true,
    truncatedBy: truncation.truncatedBy,
    totalLines: truncation.totalLines,
    totalBytes: truncation.totalBytes,
    outputLines: truncation.outputLines,
    outputBytes: truncation.outputBytes,
    fullOutputPath,
  };
}
