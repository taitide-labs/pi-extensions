import type { Api, Model } from "@earendil-works/pi-ai";
import { describe, expect, test } from "bun:test";
import type { SearchConfig } from "@/web-tools/config.ts";
import {
  buildAlphaSearchRequest,
  buildCodexUserAgent,
  type CodexEnvironment,
  executeCodexSearch,
  extractChatGptAccountId,
  resolveAlphaSearchUrl,
  resolveSearchTarget,
} from "@/web-tools/search-codex.ts";

function makeFakeCodexJwt(accountId: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      sub: "user_test",
      "https://api.openai.com/auth": {
        chatgpt_account_id: accountId,
      },
    }),
  ).toString("base64url");
  return `${header}.${payload}.fake_signature`;
}

function makeModel(overrides: Partial<Model<Api>> & { provider: string; id: string }): Model<Api> {
  return {
    name: overrides.id,
    api: "openai-codex-responses",
    baseUrl: "https://chatgpt.com/backend-api",
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 16_384,
    ...overrides,
  };
}

function redactAuthHeaderForSnapshot(
  headers: Readonly<Record<string, string>>,
  expectedToken: string,
): Record<string, string> {
  const sanitized: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === "authorization") {
      expect(value).toBe(`Bearer ${expectedToken}`);
      sanitized[key] = "Bearer <codex-oauth-access-token>";
    } else {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

const FIXED_ENV: CodexEnvironment = {
  osType: "Mac OS",
  osVersion: "24.3.0",
  arch: "aarch64",
  terminal: "ghostty/1.1.0",
};

const BASE_CONFIG: SearchConfig = {
  model: { provider: "openai-codex", id: "gpt-6-luna" },
  maxOutputTokens: 10_000,
  timeoutMs: 60_000,
  codexVersion: "0.179.0",
};

describe("OpenAI Codex alpha/search request contract snapshots", () => {
  test("minimal isolated search request (URL, method, redirect, headers, body) matches snapshot", () => {
    const token = makeFakeCodexJwt("acct_test_12345");
    const request = buildAlphaSearchRequest(
      {
        queries: ["bun test snapshot testing", "defuddle markdown extraction"],
      },
      BASE_CONFIG,
      {
        url: "https://chatgpt.com/backend-api/codex/alpha/search",
        modelId: "gpt-6-luna",
        apiKey: token,
        accountId: "acct_test_12345",
        headers: {},
      },
      { requestId: "00000000-0000-4000-8000-000000000001", env: FIXED_ENV },
    );

    expect({
      ...request,
      headers: redactAuthHeaderForSnapshot(request.headers, token),
    }).toMatchSnapshot("minimal isolated alpha/search request");
    expect(request.body.input).toBeUndefined();
    expect(Object.keys(request.headers).toSorted()).toEqual([
      "Accept",
      "Authorization",
      "Content-Type",
      "User-Agent",
      "chatgpt-account-id",
      "originator",
    ]);
  });

  test("full search request with recencyDays, domains, and configured contextSize matches snapshot", () => {
    const token = makeFakeCodexJwt("acct_test_99999");
    const request = buildAlphaSearchRequest(
      {
        queries: ["Rust 2024 edition release notes"],
        recencyDays: 30,
        domains: ["https://blog.rust-lang.org/2025/", "doc.rust-lang.org", "blog.rust-lang.org"],
      },
      { ...BASE_CONFIG, contextSize: "high", maxOutputTokens: 6000 },
      {
        url: "https://chatgpt.com/backend-api/codex/alpha/search",
        modelId: "gpt-6-luna",
        apiKey: token,
        accountId: "acct_test_99999",
        headers: {},
      },
      { requestId: "00000000-0000-4000-8000-000000000002", env: FIXED_ENV },
    );

    expect({
      ...request,
      headers: redactAuthHeaderForSnapshot(request.headers, token),
    }).toMatchSnapshot("full alpha/search request with filters");
  });

  test("wire HTTP request captured via fetch matches snapshot and omits all pi headers", async () => {
    const token = makeFakeCodexJwt("acct_wire_001");
    const captured: Array<{
      url: string;
      method: string | undefined;
      redirect: RequestInit["redirect"];
      headers: Record<string, string>;
      body: unknown;
    }> = [];

    const mockFetch: typeof globalThis.fetch = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const headersObj: Record<string, string> = {};
        for (const [key, value] of new Headers(init?.headers).entries()) {
          headersObj[key] = value;
        }
        captured.push({
          url: String(input),
          method: init?.method,
          redirect: init?.redirect,
          headers: redactAuthHeaderForSnapshot(
            Object.fromEntries(
              Object.entries(headersObj).toSorted(([a], [b]) => a.localeCompare(b)),
            ),
            token,
          ),
          body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        });

        return new Response(
          JSON.stringify({
            encrypted_output: "opaque_ciphertext_should_be_dropped",
            output: "Clean result\uE200cite\uE202turn0search0\uE201 [wordlim 200] [turn0search0]",
            results: [
              {
                type: "text_result",
                ref_id: "turn0search0",
                title: "Rust Blog [turn0search0]",
                url: "https://blog.rust-lang.org/post?utm_source=openai&ref=1",
                snippet: "Release summary\uE200entity\uE201 with details.",
                published_at: "2026-01-15",
              },
              {
                type: "image_result",
                url: "https://blog.rust-lang.org/img.png",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
      { preconnect: globalThis.fetch.preconnect },
    );

    const model = makeModel({ provider: "openai-codex", id: "gpt-6-luna" });
    const foundCalls: Array<[string, string]> = [];
    const result = await executeCodexSearch(
      { queries: ["rust release"] },
      BASE_CONFIG,
      {
        find: (provider, id) => {
          foundCalls.push([provider, id]);
          return provider === model.provider && id === model.id ? model : undefined;
        },
        getApiKeyAndHeaders: async () => ({
          ok: true,
          apiKey: token,
          headers: {
            "OpenAI-Beta": "responses=experimental",
            Session_ID: "should-be-stripped",
          },
        }),
      },
      {
        fetchFn: mockFetch,
        createRequestId: () => "00000000-0000-4000-8000-000000000003",
        env: FIXED_ENV,
      },
    );

    expect(foundCalls).toEqual([["openai-codex", "gpt-6-luna"]]);
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchSnapshot("captured wire HTTP request to alpha/search");
    expect(result).toEqual({
      output: "Clean result",
      items: [
        {
          title: "Rust Blog",
          url: "https://blog.rust-lang.org/post?ref=1",
          snippet: "Release summary with details.",
          publishedAt: "2026-01-15",
        },
      ],
    });
  });

  test("resolves third-party OpenAI and Codex proxy providers without requiring ChatGPT JWT", async () => {
    expect(resolveAlphaSearchUrl("https://chatgpt.com/backend-api", "openai-codex-responses")).toBe(
      "https://chatgpt.com/backend-api/codex/alpha/search",
    );
    expect(resolveAlphaSearchUrl("https://api.openai.com/v1", "openai-responses")).toBe(
      "https://api.openai.com/v1/alpha/search",
    );
    expect(resolveAlphaSearchUrl("http://127.0.0.1:8317/v1", "openai-completions")).toBe(
      "http://127.0.0.1:8317/v1/alpha/search",
    );
    expect(
      resolveAlphaSearchUrl("https://proxy.example.com/v1/responses", "openai-responses"),
    ).toBe("https://proxy.example.com/v1/alpha/search");
    expect(
      resolveAlphaSearchUrl("https://relay.example.com/backend-api", "openai-codex-responses"),
    ).toBe("https://relay.example.com/backend-api/codex/alpha/search");

    const proxyModel = makeModel({
      provider: "my-openai",
      id: "gpt-6-luna",
      api: "openai-responses",
      baseUrl: "https://proxy.example.com/v1",
      headers: { "X-Proxy-Tag": "keep", "X-Remove": "drop" },
    });
    const target = await resolveSearchTarget(
      { ...BASE_CONFIG, model: { provider: "my-openai", id: "gpt-6-luna" } },
      {
        find: (provider, id) =>
          provider === "my-openai" && id === "gpt-6-luna" ? proxyModel : undefined,
        getApiKeyAndHeaders: async () => ({
          ok: true,
          apiKey: "sk-third-party-key",
          headers: { "X-Remove": null, "X-Gateway": "v1", "OpenAI-Beta": "strip-me" },
        }),
      },
    );

    expect(target).toEqual({
      url: "https://proxy.example.com/v1/alpha/search",
      modelId: "gpt-6-luna",
      apiKey: "sk-third-party-key",
      headers: { "X-Proxy-Tag": "keep", "X-Gateway": "v1" },
    });

    const req = buildAlphaSearchRequest({ queries: ["hello"] }, BASE_CONFIG, target, {
      requestId: "00000000-0000-4000-8000-000000000004",
      env: FIXED_ENV,
    });
    expect(req.url).toBe("https://proxy.example.com/v1/alpha/search");
    expect(req.headers.Authorization).toBe("Bearer sk-third-party-key");
    expect(req.headers["chatgpt-account-id"]).toBeUndefined();
    expect(req.headers["X-Proxy-Tag"]).toBe("keep");
    expect(req.headers["X-Gateway"]).toBe("v1");
  });

  test("User-Agent aligns with Codex CLI format", () => {
    expect(buildCodexUserAgent("0.179.0", FIXED_ENV)).toBe(
      "codex_cli_rs/0.179.0 (Mac OS 24.3.0; aarch64) ghostty/1.1.0",
    );
  });

  test("extracts chatgpt_account_id from JWT and rejects invalid tokens", () => {
    expect(extractChatGptAccountId(makeFakeCodexJwt("acct_abc"))).toBe("acct_abc");
    expect(() => extractChatGptAccountId("not-a-jwt")).toThrow(/not a valid JWT/);
  });

  test("fails fast when search.model is missing, unknown, or unauthenticated", async () => {
    await expect(
      resolveSearchTarget(
        { ...BASE_CONFIG, model: undefined },
        {
          find: () => undefined,
          getApiKeyAndHeaders: async () => ({ ok: false, error: "unused" }),
        },
      ),
    ).rejects.toThrow(/search\.model is not configured/);

    await expect(
      resolveSearchTarget(BASE_CONFIG, {
        find: () => undefined,
        getApiKeyAndHeaders: async () => ({ ok: false, error: "unused" }),
      }),
    ).rejects.toThrow(/Search model not found.*openai-codex\/gpt-6-luna/);

    const codexModel = makeModel({ provider: "openai-codex", id: "gpt-6-luna" });
    await expect(
      resolveSearchTarget(BASE_CONFIG, {
        find: () => codexModel,
        getApiKeyAndHeaders: async () => ({
          ok: false,
          error: 'No API key found for "openai-codex"',
        }),
      }),
    ).rejects.toThrow(/Search model auth failed/);
  });

  test("redacts bearer token from HTTP error messages", async () => {
    const token = makeFakeCodexJwt("acct_err");
    const model = makeModel({ provider: "openai-codex", id: "gpt-6-luna" });
    const mockFetch: typeof globalThis.fetch = Object.assign(
      async () => new Response(`Unauthorized token ${token}`, { status: 401 }),
      { preconnect: globalThis.fetch.preconnect },
    );

    let thrownMessage = "";
    try {
      await executeCodexSearch(
        { queries: ["test"] },
        BASE_CONFIG,
        {
          find: () => model,
          getApiKeyAndHeaders: async () => ({ ok: true, apiKey: token }),
        },
        { fetchFn: mockFetch, env: FIXED_ENV },
      );
    } catch (error) {
      thrownMessage = error instanceof Error ? error.message : String(error);
    }
    expect(thrownMessage).toContain("HTTP 401");
    expect(thrownMessage).toContain("[REDACTED]");
    expect(thrownMessage).not.toContain(token);
  });
});
