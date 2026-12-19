import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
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

function makeCodexModel(id: string): Model<Api> {
  return {
    id,
    name: id,
    api: "openai-codex-responses",
    provider: "openai-codex",
    baseUrl: "https://chatgpt.com/backend-api",
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 16_384,
  };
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
    const { dir, tools } = registerToolsForTest(
      { search: { model: "openai-codex/gpt-6-luna" } },
      mockFetch,
    );
    try {
      const searchTool = tools.get("web_search");
      const fetchTool = tools.get("web_fetch");
      expect(searchTool).toBeDefined();
      expect(fetchTool).toBeDefined();
      expect(tools.has("fetch_content")).toBe(false);
      if (!searchTool || !fetchTool) {
        throw new Error("Expected web_search and web_fetch tools");
      }
      expect(normalizeToolSnapshot(searchTool)).toMatchSnapshot("web_search tool definition");
      expect(normalizeToolSnapshot(fetchTool)).toMatchSnapshot("web_fetch tool definition");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("tool output block shapes match snapshot for raw and truncated modes", async () => {
    const token = makeFakeCodexJwt("acct_snap_1");
    const codexModel = makeCodexModel("gpt-6-luna");
    const longPage = "# Guide\n\n" + "Line of documentation content.\n".repeat(40);
    const longSearchOutput = "Detailed search finding line.\n".repeat(30);
    const mockFetch: typeof globalThis.fetch = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/codex/alpha/search")) {
          const body = typeof init?.body === "string" ? init.body : "";
          const isLong = body.includes("long query");
          return new Response(
            JSON.stringify({
              output: isLong
                ? longSearchOutput
                : "Bun 1.4.5 ships built-in snapshot testing ([docs](https://bun.sh/docs/test/snapshots?utm_source=openai)). \uE200cite\uE202turn0search0\uE201 [wordlim: 200]",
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
      { search: { model: "openai-codex/gpt-6-luna" } },
      mockFetch,
      {
        maxOutputBytes: 500,
        writeFullOutput: (_content, prefix) => `/tmp/${prefix}-snapshot.md`,
      },
    );
    try {
      const searchTool = tools.get("web_search");
      const fetchTool = tools.get("web_fetch");
      if (!searchTool || !fetchTool) {
        throw new Error("Expected web_search and web_fetch tools");
      }
      const fakeCtx = {
        modelRegistry: {
          find: (provider: string, id: string) =>
            provider === "openai-codex" && id === "gpt-6-luna" ? codexModel : undefined,
          getApiKeyAndHeaders: async () => ({ ok: true, apiKey: token }),
        },
      } as unknown as ExtensionToolContext;

      const rawSearch = await searchTool.execute(
        "snap-s-raw",
        { queries: ["bun snapshots"] },
        undefined,
        undefined,
        fakeCtx,
      );
      const truncSearch = await searchTool.execute(
        "snap-s-trunc",
        { queries: ["long query"] },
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

      expect(rawSearch.content).toMatchSnapshot("web_search raw output blocks");
      expect(truncSearch.content).toMatchSnapshot("web_search truncated output blocks");
      expect(rawFetch.content).toMatchSnapshot("web_fetch raw output blocks");
      expect(truncFetch.content).toMatchSnapshot("web_fetch truncated output blocks");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("loads cleanly through pi DefaultResourceLoader and registers web_search + web_fetch", async () => {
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
      expect(registeredTools).toContain("web_fetch");
      expect(registeredTools).not.toContain("fetch_content");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("web_fetch falls back to HTML when text/markdown returns a near-empty shell, and both tools spill truncated output to disk", async () => {
    const token = makeFakeCodexJwt("acct_spill_1");
    const codexModel = makeCodexModel("gpt-6-luna");
    const accepts: string[] = [];
    const mockFetch: typeof globalThis.fetch = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/codex/alpha/search")) {
          return new Response(
            JSON.stringify({
              output: "Search spill line.\n".repeat(40),
              results: [],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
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

    const { dir, tools } = registerToolsForTest(
      { search: { model: "openai-codex/gpt-6-luna" } },
      mockFetch,
      {
        maxOutputBytes: 500,
      },
    );
    const savedPaths: string[] = [];
    try {
      const searchTool = tools.get("web_search");
      const fetchTool = tools.get("web_fetch");
      if (!searchTool || !fetchTool) {
        throw new Error("Expected web_search and web_fetch");
      }
      const fakeCtx = {
        modelRegistry: {
          find: (provider: string, id: string) =>
            provider === "openai-codex" && id === "gpt-6-luna" ? codexModel : undefined,
          getApiKeyAndHeaders: async () => ({ ok: true, apiKey: token }),
        },
      } as unknown as ExtensionToolContext;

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

      const truncFetchRes = await fetchTool.execute(
        "call-trunc-fetch",
        { url: "https://long.example.com/doc" },
        undefined,
        undefined,
        fakeCtx,
      );
      const fetchDetails = truncFetchRes.details as {
        fullOutputPath?: string;
        truncated?: boolean;
      };
      expect(fetchDetails.truncated).toBe(true);
      expect(fetchDetails.fullOutputPath).toBeDefined();
      if (fetchDetails.fullOutputPath) {
        savedPaths.push(fetchDetails.fullOutputPath);
        expect(existsSync(fetchDetails.fullOutputPath)).toBe(true);
        expect(readFileSync(fetchDetails.fullOutputPath, "utf8")).toContain(
          "Detailed line of markdown text.",
        );
      }

      const truncSearchRes = await searchTool.execute(
        "call-trunc-search",
        { queries: ["spill"] },
        undefined,
        undefined,
        fakeCtx,
      );
      const searchDetails = truncSearchRes.details as {
        fullOutputPath?: string;
        truncated?: boolean;
      };
      expect(searchDetails.truncated).toBe(true);
      expect(searchDetails.fullOutputPath).toBeDefined();
      if (searchDetails.fullOutputPath) {
        savedPaths.push(searchDetails.fullOutputPath);
        expect(existsSync(searchDetails.fullOutputPath)).toBe(true);
        expect(readFileSync(searchDetails.fullOutputPath, "utf8")).toContain("Search spill line.");
      }
    } finally {
      for (const path of savedPaths) {
        rmSync(path, { force: true });
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
