import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  type ExtensionContext,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { loadWebToolsConfig, type WebToolsConfigLoadResult } from "./config.ts";
import { extractMarkdownDocument, MIN_USEFUL_CONTENT_CHARS } from "./fetch-extract.ts";
import { buildFetchContentBlocks } from "./fetch-format.ts";
import { fetchDocument, type LookupFn } from "./fetch-http.ts";
import { type CodexEnvironment, executeCodexSearch } from "./search-codex.ts";
import { formatSearchMarkdown } from "./search-format.ts";
import { truncateMarkdownSafely, writeFullMarkdownTempFile } from "./truncate.ts";

export interface WebToolsExtensionOptions {
  readonly configPath?: string;
  readonly fetchFn?: typeof globalThis.fetch;
  readonly lookupFn?: LookupFn;
  readonly createRequestId?: () => string;
  readonly codexEnv?: CodexEnvironment;
  readonly maxOutputLines?: number;
  readonly maxOutputBytes?: number;
  readonly writeFullOutput?: (content: string, prefix: string) => string;
}

const WEB_SEARCH_PARAMETERS = Type.Object({
  queries: Type.Array(Type.String({ minLength: 1 }), {
    minItems: 1,
    maxItems: 4,
    description: "1 to 4 search queries to run together.",
  }),
  recencyDays: Type.Optional(
    Type.Integer({
      minimum: 1,
      description: "Restrict results to the last N days.",
    }),
  ),
  domains: Type.Optional(
    Type.Array(Type.String({ minLength: 1 }), {
      description: 'Restrict results to specific domains, e.g. ["docs.rs", "github.com"].',
    }),
  ),
  depth: Type.Optional(
    Type.Union([Type.Literal("low"), Type.Literal("medium"), Type.Literal("high")], {
      description: "Search context breadth.",
    }),
  ),
});

const WEB_FETCH_PARAMETERS = Type.Object({
  url: Type.String({
    minLength: 1,
    description: "HTTP or HTTPS URL to fetch.",
  }),
});

function requireUsableConfig(loadResult: WebToolsConfigLoadResult) {
  if (loadResult.status === "invalid") {
    throw new Error(`Invalid web-tools config ${loadResult.path}: ${loadResult.error}`);
  }
  return loadResult.config;
}

export function createWebToolsExtension(options?: WebToolsExtensionOptions): ExtensionFactory {
  return (pi) => {
    const configLoadResult = loadWebToolsConfig(options?.configPath);
    const maxOutputLines = options?.maxOutputLines ?? DEFAULT_MAX_LINES;
    const maxOutputBytes = options?.maxOutputBytes ?? DEFAULT_MAX_BYTES;
    const writeFullOutput = options?.writeFullOutput ?? writeFullMarkdownTempFile;
    let warnedInvalidConfig = false;

    const notifyInvalidConfigOnce = (ctx: ExtensionContext) => {
      if (warnedInvalidConfig || configLoadResult.status !== "invalid") {
        return;
      }
      warnedInvalidConfig = true;
      ctx.ui?.notify(
        `Invalid web-tools config ${configLoadResult.path}: ${configLoadResult.error}.`,
        "warning",
      );
    };

    pi.on("session_start", (_event, ctx) => {
      notifyInvalidConfigOnce(ctx);
    });

    pi.registerTool({
      name: "web_search",
      label: "Web Search",
      description: `Search the web and return Markdown results with source links. Output is truncated to ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first); if truncated, full output is saved to a temp file.`,
      promptSnippet: "Search the web and return Markdown results with sources",
      parameters: WEB_SEARCH_PARAMETERS,
      executionMode: "parallel",
      async execute(_toolCallId, params, signal, _onUpdate, ctx) {
        const config = requireUsableConfig(configLoadResult);
        const searchResult = await executeCodexSearch(
          {
            queries: params.queries,
            recencyDays: params.recencyDays,
            domains: params.domains,
            depth: params.depth,
          },
          config.search,
          ctx.modelRegistry,
          {
            fetchFn: options?.fetchFn,
            createRequestId: options?.createRequestId,
            env: options?.codexEnv,
            signal,
          },
        );

        const fullMarkdown = formatSearchMarkdown(searchResult);
        const truncated = truncateMarkdownSafely(fullMarkdown, {
          maxLines: maxOutputLines,
          maxBytes: maxOutputBytes,
          filePrefix: "pi-web-search",
          writeFullOutput,
        });

        return {
          content: [{ type: "text", text: truncated.markdown }],
          details: {
            queries: params.queries,
            resultCount: searchResult.items.length,
            totalLines: truncated.totalLines,
            totalBytes: truncated.totalBytes,
            truncated: truncated.truncated,
            ...(truncated.fullOutputPath ? { fullOutputPath: truncated.fullOutputPath } : {}),
          },
        };
      },
    });

    pi.registerTool({
      name: "web_fetch",
      label: "Web Fetch",
      description: `Fetch a web page as Markdown. Output is truncated to ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first); if truncated, full output is saved to a temp file.`,
      promptSnippet: "Fetch a URL and return its content as Markdown",
      parameters: WEB_FETCH_PARAMETERS,
      executionMode: "parallel",
      async execute(_toolCallId, params, signal) {
        const config = requireUsableConfig(configLoadResult);
        const fetched = await fetchDocument(params.url, config.fetch, {
          fetchFn: options?.fetchFn,
          lookupFn: options?.lookupFn,
          signal,
        });
        let extracted = await extractMarkdownDocument(fetched);

        if (fetched.kind === "markdown" && extracted.markdown.length < MIN_USEFUL_CONTENT_CHARS) {
          try {
            const htmlFetched = await fetchDocument(params.url, config.fetch, {
              fetchFn: options?.fetchFn,
              lookupFn: options?.lookupFn,
              preferMarkdown: false,
              signal,
            });
            const htmlExtracted = await extractMarkdownDocument(htmlFetched);
            if (htmlExtracted.markdown.length > extracted.markdown.length) {
              extracted = htmlExtracted;
            }
          } catch {
            if (!extracted.markdown) {
              throw new Error("Could not extract readable Markdown content from page.");
            }
          }
        }

        const truncated = truncateMarkdownSafely(extracted.markdown, {
          maxLines: maxOutputLines,
          maxBytes: maxOutputBytes,
          filePrefix: "pi-web-fetch",
          writeFullOutput,
        });
        return {
          content: buildFetchContentBlocks(extracted, truncated.markdown),
          details: {
            url: extracted.url,
            title: extracted.title,
            source: extracted.source,
            totalLines: truncated.totalLines,
            totalBytes: truncated.totalBytes,
            truncated: truncated.truncated,
            ...(truncated.fullOutputPath ? { fullOutputPath: truncated.fullOutputPath } : {}),
          },
        };
      },
    });
  };
}

export default createWebToolsExtension();
