import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEventStream,
  Context,
  Model,
} from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionToolContext,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { describe, expect, test } from "bun:test";
import type { LookupFn } from "@/web-tools/fetch-http.ts";
import { createWebToolsExtension, type WebToolsExtensionOptions } from "@/web-tools/index.ts";
import { loadPackageExtensions } from "../helpers/extension-loader.ts";

const publicLookup: LookupFn = async () => [{ address: "93.184.216.34", family: 4 }];

function makeFakeCodexJwt(accountId: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: accountId } }),
  ).toString("base64url");
  return `${header}.${payload}.sig`;
}

function makeTestModel(provider: string, id: string): Model<Api> {
  return {
    id,
    name: id,
    api: "openai-codex-responses",
    provider,
    baseUrl: "https://chatgpt.com/backend-api",
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 16_384,
  };
}

function makeStream(text: string, model: Model<Api>): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  const message: AssistantMessage = {
    role: "assistant",
    content: [{ type: "text", text }],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 100,
      output: 40,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 140,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.now(),
  };
  queueMicrotask(() => {
    stream.push({ type: "done", reason: "stop", message });
    stream.end(message);
  });
  return stream;
}

function registerToolsForTest(
  config: Record<string, unknown>,
  fetchFn: typeof globalThis.fetch,
  extra?: Partial<WebToolsExtensionOptions>,
): { dir: string; tools: Map<string, ToolDefinition> } {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-tools-ext-"));
  const configPath = join(dir, "web-tools.json");
  writeFileSync(configPath, JSON.stringify(config), "utf8");

  const tools = new Map<string, ToolDefinition>();
  const fakePi = {
    on: () => {},
    registerTool: (tool: ToolDefinition) => {
      tools.set(tool.name, tool);
    },
  };

  const factory = createWebToolsExtension({
    configPath,
    fetchFn,
    lookupFn: publicLookup,
    createRequestId: () => "00000000-0000-4000-8000-000000000099",
    codexEnv: { osType: "Mac OS", osVersion: "24.3.0", arch: "aarch64", terminal: "ghostty/1.1.0" },
    now: () => new Date(2026, 11, 19),
    ...extra,
  });
  factory(fakePi as unknown as ExtensionAPI);
  return { dir, tools };
}

function normalizeToolSnapshot(tool: ToolDefinition) {
  return {
    name: tool.name,
    label: tool.label,
    description: tool.description,
    promptSnippet: tool.promptSnippet,
    promptGuidelines: tool.promptGuidelines,
    parameters: tool.parameters,
    executionMode: tool.executionMode,
  };
}

describe("web-tools extension integration", () => {
  test("registered tool schemas and descriptions match snapshot", () => {
    const mockFetch: typeof globalThis.fetch = Object.assign(
      async () => new Response("unused", { status: 200 }),
      { preconnect: globalThis.fetch.preconnect },
    );
    const { dir, tools } = registerToolsForTest({ search: { model: "gpt-6-luna" } }, mockFetch);
    try {
      const searchTool = tools.get("web_search");
      const fetchTool = tools.get("fetch_content");
      expect(searchTool).toBeDefined();
      expect(fetchTool).toBeDefined();
      if (!searchTool || !fetchTool) {
        throw new Error("Expected web_search and fetch_content tools");
      }
      expect(normalizeToolSnapshot(searchTool)).toMatchSnapshot("web_search tool definition");
      expect(normalizeToolSnapshot(fetchTool)).toMatchSnapshot("fetch_content tool definition");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("tool output block shapes match snapshot for raw, truncated, and summarized modes", async () => {
    const token = makeFakeCodexJwt("acct_snap_1");
    const longPage = "# Guide\n\n" + "Line of documentation content.\n".repeat(40);
    const mockFetch: typeof globalThis.fetch = Object.assign(
      async (input: string | URL | Request) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/codex/alpha/search")) {
          return new Response(
            JSON.stringify({
              output:
                "Bun 1.4.5 ships built-in snapshot testing. \uE200cite\uE202turn0search0\uE201 [wordlim: 200]",
              results: [
                {
                  type: "text_result",
                  title: "Bun Test Snapshots",
                  url: "https://bun.sh/docs/test/snapshots?utm_source=openai&trk=abc",
                  snippet: "Built-in Jest-compatible snapshot assertions in bun:test.",
                  published_at: "2026-10-01",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url === "https://example.com/long") {
          return new Response(longPage, {
            status: 200,
            headers: { "Content-Type": "text/markdown" },
          });
        }
        return new Response("# Pricing\n\nPro plan costs $20/month.\n", {
          status: 200,
          headers: { "Content-Type": "text/markdown" },
        });
      },
      { preconnect: globalThis.fetch.preconnect },
    );

    const { dir, tools } = registerToolsForTest(
      { search: { model: "gpt-6-luna" }, fetch: { maxChars: 500 } },
      mockFetch,
      { writeFullOutput: () => "/tmp/pi-fetch-snapshot.md" },
    );
    try {
      const searchTool = tools.get("web_search");
      const fetchTool = tools.get("fetch_content");
      if (!searchTool || !fetchTool) {
        throw new Error("Expected web_search and fetch_content tools");
      }
      const sessionModel = makeTestModel("openai-codex", "gpt-6-luna");
      const fakeCtx = {
        model: sessionModel,
        modelRegistry: {
          getProviderAuth: async () => ({ auth: { apiKey: token }, source: "OAuth" }),
          find: () => sessionModel,
          streamSimple: (model: Model<Api>, context: Context) =>
            makeStream(
              context.systemPrompt?.includes("fetched page")
                ? "The Pro plan costs $20/month."
                : "Bun 1.4.5 includes built-in snapshot testing.\n\n## Sources\n\n- [Bun Test Snapshots](https://bun.sh/docs/test/snapshots)",
              model,
            ),
        },
      } as unknown as ExtensionToolContext;

      const rawSearch = await searchTool.execute(
        "snap-s-raw",
        { queries: ["bun snapshots"] },
        undefined,
        undefined,
        fakeCtx,
      );
      const sumSearch = await searchTool.execute(
        "snap-s-sum",
        { queries: ["bun snapshots"], summarize: true },
        undefined,
        undefined,
        fakeCtx,
      );
      const rawFetch = await fetchTool.execute(
        "snap-f-raw",
        { url: "https://example.com/pricing" },
        undefined,
        undefined,
        fakeCtx,
      );
      const truncFetch = await fetchTool.execute(
        "snap-f-trunc",
        { url: "https://example.com/long" },
        undefined,
        undefined,
        fakeCtx,
      );
      const sumFetch = await fetchTool.execute(
        "snap-f-sum",
        { url: "https://example.com/pricing", prompt: "What is the price?" },
        undefined,
        undefined,
        fakeCtx,
      );

      expect(rawSearch.content).toMatchSnapshot("web_search raw output blocks");
      expect(sumSearch.content).toMatchSnapshot("web_search summarized output blocks");
      expect(rawFetch.content).toMatchSnapshot("fetch_content raw output blocks");
      expect(truncFetch.content).toMatchSnapshot("fetch_content truncated output blocks");
      expect(sumFetch.content).toMatchSnapshot("fetch_content summarized output blocks");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("loads cleanly through pi DefaultResourceLoader and registers web_search + fetch_content", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-web-tools-loader-"));
    try {
      const loaded = await loadPackageExtensions({
        cwd: process.cwd(),
        agentDir: dir,
        additionalExtensionPaths: [join(process.cwd(), "extensions/web-tools/index.ts")],
      });
      const registeredTools: string[] = [];
      for (const ext of loaded.extensions) {
        for (const name of ext.tools.keys()) {
          registeredTools.push(name);
        }
      }
      expect(registeredTools).toContain("web_search");
      expect(registeredTools).toContain("fetch_content");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("uses dedicated system prompts with Current date, supports current[:level], and propagates summary errors", async () => {
    const token = makeFakeCodexJwt("acct_ext_1");
    const capturedContexts: Array<{
      modelId: string;
      systemPrompt: string;
      cacheRetention: unknown;
      reasoning: unknown;
    }> = [];
    const mockFetch: typeof globalThis.fetch = Object.assign(
      async (input: string | URL | Request) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/codex/alpha/search")) {
          return new Response(
            JSON.stringify({
              output: "Raw answer \uE200cite\uE202turn0search0\uE201 [wordlim 200]",
              results: [
                {
                  type: "text_result",
                  title: "Bun Docs",
                  url: "https://bun.sh/docs?utm_source=openai",
                  snippet: "Fast JS runtime.",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("# Pricing\n\nPro plan costs $20/month.\n", {
          status: 200,
          headers: { "Content-Type": "text/markdown" },
        });
      },
      { preconnect: globalThis.fetch.preconnect },
    );

    const { dir, tools } = registerToolsForTest(
      {
        search: {
          model: "gpt-6-luna",
          autoSummary: {
            enabled: true,
            model: "current:low",
            maxOutputTokens: 800,
          },
        },
        fetch: {
          summaryModel: "current:off",
          summaryMaxOutputTokens: 500,
        },
      },
      mockFetch,
    );

    try {
      const searchTool = tools.get("web_search");
      const fetchTool = tools.get("fetch_content");
      if (!searchTool || !fetchTool) {
        throw new Error("Expected tools");
      }
      const sessionModel = makeTestModel("anthropic", "claude-sonnet-4-6");
      const fakeCtx = {
        model: sessionModel,
        modelRegistry: {
          getProviderAuth: async () => ({ auth: { apiKey: token }, source: "OAuth" }),
          find: () => undefined,
          streamSimple: (
            model: Model<Api>,
            context: Context,
            opts?: { cacheRetention?: unknown; reasoning?: unknown },
          ) => {
            capturedContexts.push({
              modelId: `${model.provider}/${model.id}`,
              systemPrompt: context.systemPrompt ?? "",
              cacheRetention: opts?.cacheRetention,
              reasoning: opts?.reasoning,
            });
            return makeStream("Concise answer.", model);
          },
        },
      } as unknown as ExtensionToolContext;

      const searchRes = await searchTool.execute(
        "call-s",
        { queries: ["bun runtime"] },
        undefined,
        undefined,
        fakeCtx,
      );
      const fetchRes = await fetchTool.execute(
        "call-f",
        { url: "https://example.com/pricing", prompt: "What is the price?" },
        undefined,
        undefined,
        fakeCtx,
      );

      expect(searchRes.usage?.totalTokens).toBe(140);
      expect(fetchRes.usage?.totalTokens).toBe(140);
      expect(capturedContexts).toHaveLength(2);
      expect(capturedContexts[0]?.modelId).toBe("anthropic/claude-sonnet-4-6");
      expect(capturedContexts[0]?.reasoning).toBe("low");
      expect(capturedContexts[0]?.cacheRetention).toBe("none");
      expect(capturedContexts[0]?.systemPrompt).toContain("Current date: 2026-12-19");
      expect(capturedContexts[0]?.systemPrompt).toContain("## Sources");

      expect(capturedContexts[1]?.modelId).toBe("anthropic/claude-sonnet-4-6");
      expect(capturedContexts[1]?.reasoning).toBeUndefined();
      expect(capturedContexts[1]?.systemPrompt).toContain("Current date: 2026-12-19");
      expect(capturedContexts[1]?.systemPrompt).toContain("Not found in fetched content.");

      // Summary model failures propagate directly instead of falling back silently
      const brokenCtx = {
        model: undefined,
        modelRegistry: {
          getProviderAuth: async () => ({ auth: { apiKey: token }, source: "OAuth" }),
          find: () => undefined,
        },
      } as unknown as ExtensionToolContext;
      await expect(
        searchTool.execute("call-err", { queries: ["bun"] }, undefined, undefined, brokenCtx),
      ).rejects.toThrow(/No active model/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("fetch_content falls back to HTML when text/markdown returns a near-empty shell, and saves full truncated output to disk", async () => {
    const accepts: string[] = [];
    const mockFetch: typeof globalThis.fetch = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const accept = new Headers(init?.headers).get("accept") ?? "";
        accepts.push(accept);

        if (url === "https://shell.example.com/page") {
          if (accept.startsWith("text/markdown")) {
            return new Response("# Stub", {
              status: 200,
              headers: { "Content-Type": "text/markdown" },
            });
          }
          return new Response(
            `<!doctype html><html><head><title>Full Article</title></head><body><main><article><h1>Full Article</h1><p>${"Substantial body content for fallback verification. ".repeat(6)}</p></article></main></body></html>`,
            { status: 200, headers: { "Content-Type": "text/html" } },
          );
        }

        return new Response("# Long\n\n" + "Detailed line of markdown text.\n".repeat(40), {
          status: 200,
          headers: { "Content-Type": "text/markdown" },
        });
      },
      { preconnect: globalThis.fetch.preconnect },
    );

    const { dir, tools } = registerToolsForTest({ fetch: { maxChars: 500 } }, mockFetch);
    let savedPath: string | undefined;
    try {
      const fetchTool = tools.get("fetch_content");
      if (!fetchTool) {
        throw new Error("Expected fetch_content");
      }
      const fakeCtx = {} as unknown as ExtensionToolContext;

      const fallbackRes = await fetchTool.execute(
        "call-fallback",
        { url: "https://shell.example.com/page" },
        undefined,
        undefined,
        fakeCtx,
      );
      expect(accepts[0]?.startsWith("text/markdown")).toBe(true);
      expect(accepts[1]?.startsWith("text/html")).toBe(true);
      expect(fallbackRes.content[0]?.type === "text" ? fallbackRes.content[0].text : "").toContain(
        "Substantial body content for fallback verification.",
      );

      const truncRes = await fetchTool.execute(
        "call-trunc",
        { url: "https://long.example.com/doc" },
        undefined,
        undefined,
        fakeCtx,
      );
      const details = truncRes.details as { fullOutputPath?: string; truncated?: boolean };
      savedPath = details.fullOutputPath;
      expect(details.truncated).toBe(true);
      expect(savedPath).toBeDefined();
      if (savedPath) {
        expect(existsSync(savedPath)).toBe(true);
        expect(readFileSync(savedPath, "utf8")).toContain("Detailed line of markdown text.");
      }
    } finally {
      if (savedPath) {
        rmSync(savedPath, { force: true });
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
