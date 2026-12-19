import type { ExtensionContext, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { loadWebToolsConfig, type WebToolsConfigLoadResult } from "./config.ts";
import { extractMarkdownDocument, truncateMarkdownSafely } from "./fetch-extract.ts";
import { buildFetchContentBlocks } from "./fetch-format.ts";
import { fetchDocument } from "./fetch-http.ts";
import { type CodexEnvironment, executeCodexSearch } from "./search-codex.ts";
import { buildSearchContentBlocks, buildSearchSummaryInput } from "./search-format.ts";
import { summarizeUntrustedMarkdown } from "./summarize.ts";

export interface WebToolsExtensionOptions {
  readonly configPath?: string;
  readonly fetchFn?: typeof globalThis.fetch;
  readonly createRequestId?: () => string;
  readonly codexEnv?: CodexEnvironment;
}

const WEB_SEARCH_PARAMETERS = Type.Object({
  queries: Type.Array(Type.String({ minLength: 1 }), {
    minItems: 1,
    maxItems: 4,
    description: "1 to 4 independent search queries to run in one request.",
  }),
  prompt: Type.Optional(
    Type.String({
      minLength: 1,
      description:
        "Optional question or focus instruction for local model summarization of the search results (automatically triggers summarization; never sent upstream to OpenAI).",
    }),
  ),
  recencyDays: Type.Optional(
    Type.Integer({
      minimum: 1,
      description: "Restrict results to the last N days.",
    }),
  ),
  domains: Type.Optional(
    Type.Array(Type.String({ minLength: 1 }), {
      description: "Restrict results to specific domains, e.g. ['docs.rs', 'github.com'].",
    }),
  ),
  depth: Type.Optional(
    Type.Union([Type.Literal("low"), Type.Literal("medium"), Type.Literal("high")], {
      description: "Search context breadth.",
    }),
  ),
  summarize: Type.Optional(
    Type.Boolean({
      description: "Override configured autoSummary for this call.",
    }),
  ),
});

const FETCH_CONTENT_PARAMETERS = Type.Object({
  url: Type.String({
    minLength: 1,
    description: "HTTP or HTTPS URL to fetch and return as clean Markdown.",
  }),
  prompt: Type.Optional(
    Type.String({
      minLength: 1,
      description:
        "Optional question or extraction instruction to summarize the fetched Markdown using a model.",
    }),
  ),
  maxChars: Type.Optional(
    Type.Integer({
      minimum: 500,
      description:
        "Override configured maximum Markdown characters returned when prompt is omitted.",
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
      description:
        "Search the web via OpenAI Codex standalone search (alpha/search) and return sanitized Markdown results with sources. Sends no conversation history and uses isolated Codex headers.",
      promptSnippet: "Search the web and return clean Markdown results and source links.",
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

        const hasPrompt = typeof params.prompt === "string" && params.prompt.trim().length > 0;
        const shouldSummarize =
          params.summarize ?? (hasPrompt || config.search.autoSummary.enabled);
        if (shouldSummarize) {
          const summaryInstruction =
            params.prompt?.trim() ||
            `Summarize the search results concisely for queries: ${params.queries.join("; ")}.`;
          const summary = await summarizeUntrustedMarkdown(
            {
              content: buildSearchSummaryInput(searchResult),
              instruction: summaryInstruction,
              sourceLabel: `web_search(${params.queries.join(", ")})`,
              modelSelector: config.search.autoSummary.model,
              maxOutputTokens: config.search.autoSummary.maxOutputTokens,
            },
            ctx,
            signal,
          );
          return {
            content: buildSearchContentBlocks(searchResult, summary.markdown),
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
        "Fetch an HTTP/HTTPS URL and extract clean Markdown (prefers text/markdown content negotiation, otherwise parses HTML with Defuddle). Optionally answers a prompt against the extracted page. Fails fast on JS-only SPA shells or Cloudflare challenges.",
      promptSnippet: "Fetch a URL as clean Markdown or answer a prompt from its content.",
      parameters: FETCH_CONTENT_PARAMETERS,
      executionMode: "parallel",
      async execute(_toolCallId, params, signal, _onUpdate, ctx) {
        const config = requireUsableConfig(configLoadResult);
        const fetched = await fetchDocument(params.url, config.fetch, {
          fetchFn: options?.fetchFn,
          signal,
        });
        const extracted = await extractMarkdownDocument(fetched);

        if (params.prompt) {
          const summary = await summarizeUntrustedMarkdown(
            {
              content: extracted.markdown,
              instruction: params.prompt,
              sourceLabel: extracted.url,
              modelSelector: config.fetch.summaryModel,
              maxOutputTokens: config.fetch.summaryMaxOutputTokens,
            },
            ctx,
            signal,
          );
          return {
            content: buildFetchContentBlocks(extracted, summary.markdown, {
              truncated: summary.truncatedInput,
              totalChars: extracted.markdown.length,
              summaryModel: summary.model,
            }),
            usage: summary.usage,
            details: {
              url: extracted.url,
              title: extracted.title,
              source: extracted.source,
              totalChars: extracted.markdown.length,
              truncated: summary.truncatedInput,
              summarizedBy: summary.model,
            },
          };
        }

        const maxChars = params.maxChars ?? config.fetch.maxChars;
        const truncated = truncateMarkdownSafely(extracted.markdown, maxChars);
        return {
          content: buildFetchContentBlocks(extracted, truncated.markdown, {
            truncated: truncated.truncated,
            totalChars: truncated.totalChars,
          }),
          details: {
            url: extracted.url,
            title: extracted.title,
            source: extracted.source,
            totalChars: truncated.totalChars,
            truncated: truncated.truncated,
          },
        };
      },
    });
  };
}

export default createWebToolsExtension();
