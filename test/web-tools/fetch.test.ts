import { describe, expect, test } from "bun:test";
import { DEFAULT_WEB_TOOLS_CONFIG } from "@/web-tools/config.ts";
import {
  cleanMarkdown,
  extractMarkdownDocument,
  truncateMarkdownSafely,
} from "@/web-tools/fetch-extract.ts";
import { fetchDocument, validateFetchUrl } from "@/web-tools/fetch-http.ts";

function makeMockFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): typeof globalThis.fetch {
  return Object.assign(
    (input: string | URL | Request, init?: RequestInit) =>
      Promise.resolve(handler(String(input), init)),
    { preconnect: globalThis.fetch.preconnect },
  );
}

describe("fetch_content HTTP & Markdown extraction", () => {
  test("validates http and https URLs only", () => {
    expect(validateFetchUrl("https://example.com/docs").href).toBe("https://example.com/docs");
    expect(() => validateFetchUrl("file:///etc/passwd")).toThrow(/Only http and https/);
    expect(() => validateFetchUrl("not a url")).toThrow(/Invalid URL/);
  });

  test("prefers text/markdown content negotiation and passes through cleanly", async () => {
    let sentAccept = "";
    const doc = await fetchDocument(
      "https://docs.example.com/guide",
      DEFAULT_WEB_TOOLS_CONFIG.fetch,
      {
        fetchFn: makeMockFetch((_url, init) => {
          sentAccept = new Headers(init?.headers).get("accept") ?? "";
          return new Response("# Guide Title\n\nClean **Markdown** body.\n", {
            status: 200,
            headers: { "Content-Type": "text/markdown; charset=utf-8" },
          });
        }),
      },
    );

    expect(sentAccept.startsWith("text/markdown")).toBe(true);
    const extracted = await extractMarkdownDocument(doc);
    expect(extracted).toEqual({
      url: "https://docs.example.com/guide",
      title: "Guide Title",
      source: "markdown",
      markdown: "# Guide Title\n\nClean **Markdown** body.",
    });
  });

  test("extracts clean Markdown from noisy HTML using Defuddle without nav/footer boilerplate", async () => {
    const html = `<!doctype html>
<html>
  <head><title>Defuddle Article — Example Site</title></head>
  <body>
    <header><nav><a href="/">Home</a><a href="/pricing">Pricing</a></nav></header>
    <main>
      <article>
        <h1>Understanding Event Modeling</h1>
        <p>Event Modeling maps commands, events, and read models on a single timeline so teams share one blueprint.</p>
        <p>Keeping vertical slices isolated eliminates unintended coupling between independent features and simplifies maintenance.</p>
        <pre><code class="language-ts">export const answer = 42;</code></pre>
      </article>
    </main>
    <footer>Copyright 2026 Example Corp. All rights reserved. Cookie preferences.</footer>
  </body>
</html>`;

    const extracted = await extractMarkdownDocument({
      url: "https://example.com/event-modeling",
      finalUrl: "https://example.com/event-modeling",
      status: 200,
      contentType: "text/html",
      kind: "html",
      body: html,
    });

    expect(extracted.source).toBe("html");
    expect(extracted.markdown).toContain("Event Modeling maps commands, events, and read models");
    expect(extracted.markdown).toContain("export const answer = 42;");
    expect(extracted.markdown).not.toContain("Cookie preferences");
    expect(extracted.markdown).not.toContain("<article>");
  });

  test("fails fast on JS-rendered empty SPA shells", async () => {
    const spaHtml = `<!doctype html>
<html>
  <head><title>App</title></head>
  <body>
    <div id="root"></div>
    <noscript>Please enable JavaScript to continue.</noscript>
    <script src="/a.js"></script>
    <script src="/b.js"></script>
    <script src="/c.js"></script>
    <script src="/d.js"></script>
  </body>
</html>`;

    await expect(
      extractMarkdownDocument({
        url: "https://spa.example.com",
        finalUrl: "https://spa.example.com",
        status: 200,
        contentType: "text/html",
        kind: "html",
        body: spaHtml,
      }),
    ).rejects.toThrow(/JavaScript rendering.*ego-browser/i);
  });

  test("fails fast on Cloudflare challenge pages (HTTP 200 or 403)", async () => {
    await expect(
      fetchDocument("https://cf.example.com", DEFAULT_WEB_TOOLS_CONFIG.fetch, {
        fetchFn: makeMockFetch(
          () =>
            new Response(
              `<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={};</script><script src="/cdn-cgi/challenge-platform/h/b/orchestrate"></script></body></html>`,
              { status: 200, headers: { "Content-Type": "text/html" } },
            ),
        ),
      }),
    ).rejects.toThrow(/Cloudflare challenge.*ego-browser/i);

    await expect(
      fetchDocument("https://cf403.example.com", DEFAULT_WEB_TOOLS_CONFIG.fetch, {
        fetchFn: makeMockFetch(
          () =>
            new Response("denied", {
              status: 403,
              headers: { "cf-mitigated": "challenge" },
            }),
        ),
      }),
    ).rejects.toThrow(/Cloudflare challenge.*ego-browser/i);
  });

  test("enforces maxBytes limit and rejects binary media types", async () => {
    await expect(
      fetchDocument(
        "https://big.example.com",
        { ...DEFAULT_WEB_TOOLS_CONFIG.fetch, maxBytes: 16 },
        {
          fetchFn: makeMockFetch(
            () =>
              new Response("0123456789abcdef0123456789", {
                status: 200,
                headers: { "Content-Type": "text/plain" },
              }),
          ),
        },
      ),
    ).rejects.toThrow(/maxBytes/);

    await expect(
      fetchDocument("https://img.example.com/a.png", DEFAULT_WEB_TOOLS_CONFIG.fetch, {
        fetchFn: makeMockFetch(
          () =>
            new Response(new Uint8Array([1, 2, 3]), {
              status: 200,
              headers: { "Content-Type": "image/png" },
            }),
        ),
      }),
    ).rejects.toThrow(/Unsupported content type/);
  });

  test("strips inline base64 data URIs and closes unclosed code fences on truncation", () => {
    const cleaned = cleanMarkdown(
      "Before\u200B ![Logo](data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==) and raw data:image/svg+xml;base64,PHN2Zz4= after.\n\n\n\nEnd.",
    );
    expect(cleaned).toBe("Before [Logo] and raw  after.\n\nEnd.");

    const longFence = "Intro\n\n```ts\n" + "const x = 1;\n".repeat(30) + "```\n\nFooter";
    const truncated = truncateMarkdownSafely(longFence, 120);
    expect(truncated.truncated).toBe(true);
    const fenceCount = truncated.markdown.match(/^```/gm)?.length ?? 0;
    expect(fenceCount % 2).toBe(0);
    expect(truncated.markdown).toContain("[truncated:");
  });
});
