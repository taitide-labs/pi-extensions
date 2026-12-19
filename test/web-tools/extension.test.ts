import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEventStream,
  Model,
} from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionToolContext,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { describe, expect, test } from "bun:test";
import { createWebToolsExtension } from "@/web-tools/index.ts";
import { loadPackageExtensions } from "../helpers/extension-loader.ts";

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
    createRequestId: () => "00000000-0000-4000-8000-000000000099",
    codexEnv: { osType: "Mac OS", osVersion: "24.3.0", arch: "aarch64", terminal: "ghostty/1.1.0" },
  });
  factory(fakePi as unknown as ExtensionAPI);
  return { dir, tools };
}

describe("web-tools extension integration", () => {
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

  test("web_search returns clean Markdown blocks and supports autoSummary via modelRegistry.streamSimple", async () => {
    const token = makeFakeCodexJwt("acct_ext_1");
    const summaryCalls: Array<{ modelId: string; cacheRetention: unknown }> = [];
    const mockFetch: typeof globalThis.fetch = Object.assign(
      async () =>
        new Response(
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
        ),
      { preconnect: globalThis.fetch.preconnect },
    );

    const { dir, tools } = registerToolsForTest(
      {
        search: {
          model: "gpt-6-luna",
          autoSummary: {
            enabled: true,
            model: "openai-codex/gpt-6-luna:off",
            maxOutputTokens: 800,
          },
        },
      },
      mockFetch,
    );

    try {
      const searchTool = tools.get("web_search");
      expect(searchTool).toBeDefined();
      const summaryModel = makeTestModel("openai-codex", "gpt-6-luna");
      const fakeCtx = {
        model: summaryModel,
        modelRegistry: {
          getProviderAuth: async () => ({ auth: { apiKey: token }, source: "OAuth" }),
          find: (provider: string, id: string) =>
            provider === "openai-codex" && id === "gpt-6-luna" ? summaryModel : undefined,
          streamSimple: (
            model: Model<Api>,
            _context: unknown,
            opts?: { cacheRetention?: unknown },
          ) => {
            summaryCalls.push({ modelId: model.id, cacheRetention: opts?.cacheRetention });
            return makeStream("## Concise Summary\n\nBun is a fast runtime.", model);
          },
        },
      } as unknown as ExtensionToolContext;

      const result = await searchTool?.execute(
        "call-1",
        { queries: ["bun runtime"] },
        undefined,
        undefined,
        fakeCtx,
      );

      expect(summaryCalls).toEqual([{ modelId: "gpt-6-luna", cacheRetention: "none" }]);
      expect(result?.content).toEqual([
        { type: "text", text: "## Concise Summary\n\nBun is a fast runtime." },
        {
          type: "text",
          text: "## Sources\n\n1. [Bun Docs](https://bun.sh/docs)\n   Fast JS runtime.",
        },
      ]);
      expect(result?.usage?.totalTokens).toBe(140);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("fetch_content returns raw Markdown blocks or summarized answer when prompt is supplied", async () => {
    const mockFetch: typeof globalThis.fetch = Object.assign(
      async () =>
        new Response("# Pricing\n\nPro plan costs $20/month.\n", {
          status: 200,
          headers: { "Content-Type": "text/markdown" },
        }),
      { preconnect: globalThis.fetch.preconnect },
    );

    const { dir, tools } = registerToolsForTest(
      {
        fetch: {
          summaryModel: "openai-codex/gpt-6-luna:off",
          summaryMaxOutputTokens: 500,
        },
      },
      mockFetch,
    );

    try {
      const fetchTool = tools.get("fetch_content");
      expect(fetchTool).toBeDefined();
      const summaryModel = makeTestModel("openai-codex", "gpt-6-luna");
      const fakeCtx = {
        model: summaryModel,
        modelRegistry: {
          find: () => summaryModel,
          streamSimple: (model: Model<Api>) => makeStream("Pro plan is **$20/month**.", model),
        },
      } as unknown as ExtensionToolContext;

      const rawRes = await fetchTool?.execute(
        "call-raw",
        { url: "https://example.com/pricing" },
        undefined,
        undefined,
        fakeCtx,
      );
      expect(rawRes?.content).toEqual([
        {
          type: "text",
          text: "url: https://example.com/pricing\ntitle: Pricing\nsource: markdown\ntotalChars: 36\ntruncated: false",
        },
        { type: "text", text: "# Pricing\n\nPro plan costs $20/month." },
      ]);

      const promptRes = await fetchTool?.execute(
        "call-prompt",
        { url: "https://example.com/pricing", prompt: "What is the Pro plan price?" },
        undefined,
        undefined,
        fakeCtx,
      );
      expect(promptRes?.content[0]).toEqual({
        type: "text",
        text: "url: https://example.com/pricing\ntitle: Pricing\nsource: markdown\ntotalChars: 36\ntruncated: false\nsummarizedBy: openai-codex/gpt-6-luna",
      });
      expect(promptRes?.content[1]).toEqual({
        type: "text",
        text: "Pro plan is **$20/month**.",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
