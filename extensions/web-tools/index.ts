import type { ExtensionContext, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { loadWebToolsConfig, type WebToolsConfigLoadResult } from "./config.ts";
import {
  extractMarkdownDocument,
  MIN_USEFUL_CONTENT_CHARS,
  truncateMarkdownSafely,
  writeFullMarkdownTempFile,
} from "./fetch-extract.ts";
import { buildFetchContentBlocks } from "./fetch-format.ts";
import { fetchDocument, type LookupFn } from "./fetch-http.ts";
import { type CodexEnvironment, executeCodexSearch } from "./search-codex.ts";
import { buildSearchContentBlocks, buildSearchSummaryInput } from "./search-format.ts";
import { summarizeUntrustedMarkdown } from "./summarize.ts";

export interface WebToolsExtensionOptions {
  readonly configPath?: string;
  readonly fetchFn?: typeof globalThis.fetch;
  readonly lookupFn?: LookupFn;
  readonly createRequestId?: () => string;
  readonly codexEnv?: CodexEnvironment;
  readonly now?: () => Date;
  readonly writeFullOutput?: (content: string) => string;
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
  summarize: Type.Optional(
    Type.Boolean({
      description: "Summarize results instead of returning raw output (overrides default setting).",
    }),
  ),
});

const FETCH_CONTENT_PARAMETERS = Type.Object({
  url: Type.String({
    minLength: 1,
    description: "HTTP or HTTPS URL to fetch.",
  }),
  prompt: Type.Optional(
    Type.String({
      minLength: 1,
      description: "Question or extraction instruction to answer from the fetched page.",
    }),
  ),
  maxChars: Type.Optional(
    Type.Integer({
      minimum: 500,
      description: "Maximum inline size returned when prompt is omitted.",
    }),
  ),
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
      description: "Search the web and return Markdown results with source links.",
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

        const shouldSummarize = params.summarize ?? config.search.autoSummary.enabled;
        if (shouldSummarize) {
          const summary = await summarizeUntrustedMarkdown(
            {
              task: { mode: "search", queries: params.queries },
              content: buildSearchSummaryInput(searchResult),
              modelSelector: config.search.autoSummary.model,
              maxOutputTokens: config.search.autoSummary.maxOutputTokens,
              ...(options?.now ? { now: options.now } : {}),
            },
            ctx,
            signal,
          );
          const body = summary.truncatedInput
            ? `${summary.markdown}\n\n_Note: Input was truncated to ${summary.inputChars} of ${summary.originalInputChars} chars for summary context._`
            : summary.markdown;
          return {
            content: buildSearchContentBlocks(searchResult, body),
            usage: summary.usage,
            details: {
              queries: params.queries,
              resultCount: searchResult.items.length,
              summarizedBy: summary.model,
            },
          };
        }

        return {
          content: buildSearchContentBlocks(searchResult),
          details: {
            queries: params.queries,
            resultCount: searchResult.items.length,
          },
        };
      },
    });

    pi.registerTool({
      name: "fetch_content",
      label: "Fetch Content",
      description:
        "Fetch a web page as Markdown, or answer a prompt from its content. Truncated pages save the full Markdown to a temp file for follow-up reads.",
      promptSnippet: "Fetch a URL as Markdown or answer a prompt from its content",
      parameters: FETCH_CONTENT_PARAMETERS,
      executionMode: "parallel",
      async execute(_toolCallId, params, signal, _onUpdate, ctx) {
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

        const writeFullOutput = options?.writeFullOutput ?? writeFullMarkdownTempFile;

        if (params.prompt) {
          const summary = await summarizeUntrustedMarkdown(
            {
              task: { mode: "fetch", question: params.prompt, sourceUrl: extracted.url },
              content: extracted.markdown,
              modelSelector: config.fetch.summaryModel,
              maxOutputTokens: config.fetch.summaryMaxOutputTokens,
              ...(options?.now ? { now: options.now } : {}),
            },
            ctx,
            signal,
          );
          const fullOutputPath = summary.truncatedInput
            ? writeFullOutput(extracted.markdown)
            : undefined;
          const body = fullOutputPath
            ? `${summary.markdown}\n\n[Input was truncated to ${summary.inputChars} of ${extracted.markdown.length} chars for summary context. Full output: ${fullOutputPath}]`
            : summary.markdown;

          return {
            content: buildFetchContentBlocks(extracted, body),
            usage: summary.usage,
            details: {
              url: extracted.url,
              title: extracted.title,
              source: extracted.source,
              totalChars: extracted.markdown.length,
              truncated: summary.truncatedInput,
              ...(fullOutputPath ? { fullOutputPath } : {}),
              summarizedBy: summary.model,
            },
          };
        }

        const maxChars = params.maxChars ?? config.fetch.maxChars;
        const truncated = truncateMarkdownSafely(extracted.markdown, maxChars, { writeFullOutput });
        return {
          content: buildFetchContentBlocks(extracted, truncated.markdown),
          details: {
            url: extracted.url,
            title: extracted.title,
            source: extracted.source,
            totalChars: truncated.totalChars,
            truncated: truncated.truncated,
            ...(truncated.fullOutputPath ? { fullOutputPath: truncated.fullOutputPath } : {}),
          },
        };
      },
    });
  };
}

export default createWebToolsExtension();
