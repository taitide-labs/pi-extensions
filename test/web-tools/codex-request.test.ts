import { describe, expect, test } from "bun:test";
import type { SearchConfig } from "@/web-tools/config.ts";
import {
  buildAlphaSearchRequest,
  buildCodexUserAgent,
  type CodexEnvironment,
  executeCodexSearch,
  extractChatGptAccountId,
  resolveCodexCredentials,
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
  model: "gpt-6-luna",
  maxOutputTokens: 4000,
  timeoutMs: 60_000,
  codexVersion: "0.118.0",
  autoSummary: {
    enabled: false,
    maxOutputTokens: 1500,
  },
};

describe("OpenAI Codex alpha/search request contract snapshots", () => {
  test("minimal isolated search request (URL, method, redirect, headers, body) matches snapshot", () => {
    const token = makeFakeCodexJwt("acct_test_12345");
    const request = buildAlphaSearchRequest(
      {
        queries: ["bun test snapshot testing", "defuddle markdown extraction"],
      },
      BASE_CONFIG,
      { accessToken: token, accountId: "acct_test_12345" },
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

  test("full search request with explicit standalone prompt, recencyDays, domains, and depth matches snapshot", () => {
    const token = makeFakeCodexJwt("acct_test_99999");
    const request = buildAlphaSearchRequest(
      {
        queries: ["Rust 2024 edition release notes"],
        prompt: "Focus on breaking changes in Cargo and edition migration steps.",
        recencyDays: 30,
        domains: ["https://blog.rust-lang.org/2025/", "doc.rust-lang.org", "blog.rust-lang.org"],
        depth: "high",
      },
      { ...BASE_CONFIG, maxOutputTokens: 6000 },
      { accessToken: token, accountId: "acct_test_99999" },
      { requestId: "00000000-0000-4000-8000-000000000002", env: FIXED_ENV },
    );

    expect({
      ...request,
      headers: redactAuthHeaderForSnapshot(request.headers, token),
    }).toMatchSnapshot("full alpha/search request with prompt and filters");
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

    const authProviderCalls: string[] = [];
    const result = await executeCodexSearch(
      { queries: ["rust release"] },
      BASE_CONFIG,
      {
        getProviderAuth: async (provider) => {
          authProviderCalls.push(provider);
          return { auth: { apiKey: token }, source: "OAuth" };
        },
      },
      {
        fetchFn: mockFetch,
        createRequestId: () => "00000000-0000-4000-8000-000000000003",
        env: FIXED_ENV,
      },
    );

    expect(authProviderCalls).toEqual(["openai-codex"]);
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

  test("User-Agent aligns with Codex CLI format", () => {
    expect(buildCodexUserAgent("0.118.0", FIXED_ENV)).toBe(
      "codex_cli_rs/0.118.0 (Mac OS 24.3.0; aarch64) ghostty/1.1.0",
    );
  });

  test("extracts chatgpt_account_id from JWT and rejects invalid tokens", () => {
    expect(extractChatGptAccountId(makeFakeCodexJwt("acct_abc"))).toBe("acct_abc");
    expect(() => extractChatGptAccountId("not-a-jwt")).toThrow(/not a valid JWT/);
  });

  test("fails fast when openai-codex credentials or search.model are missing", async () => {
    await expect(
      resolveCodexCredentials({ getProviderAuth: async () => undefined }),
    ).rejects.toThrow(/pi auth login openai-codex/);

    expect(() =>
      buildAlphaSearchRequest(
        { queries: ["hello"] },
        { ...BASE_CONFIG, model: undefined },
        { accessToken: makeFakeCodexJwt("acct_1"), accountId: "acct_1" },
      ),
    ).toThrow(/search\.model is not configured/);
  });

  test("redacts bearer token from HTTP error messages", async () => {
    const token = makeFakeCodexJwt("acct_err");
    const mockFetch: typeof globalThis.fetch = Object.assign(
      async () => new Response(`Unauthorized token ${token}`, { status: 401 }),
      { preconnect: globalThis.fetch.preconnect },
    );

    let thrownMessage = "";
    try {
      await executeCodexSearch(
        { queries: ["test"] },
        BASE_CONFIG,
        { getProviderAuth: async () => ({ auth: { apiKey: token }, source: "OAuth" }) },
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
