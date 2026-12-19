import { existsSync, readFileSync, rmSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import { DEFAULT_WEB_TOOLS_CONFIG } from "@/web-tools/config.ts";
import { cleanMarkdown, extractMarkdownDocument } from "@/web-tools/fetch-extract.ts";
import { truncateMarkdownSafely } from "@/web-tools/truncate.ts";
import {
  fetchDocument,
  isPrivateOrReservedIp,
  type LookupFn,
  validateFetchUrl,
} from "@/web-tools/fetch-http.ts";

function makeMockFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): typeof globalThis.fetch {
  return Object.assign(
    (input: string | URL | Request, init?: RequestInit) =>
      Promise.resolve(handler(String(input), init)),
    { preconnect: globalThis.fetch.preconnect },
  );
}

const publicLookup: LookupFn = async () => [{ address: "93.184.216.34", family: 4 }];

describe("web_fetch HTTP, SSRF, Markdown extraction & truncation", () => {
  test("validates http and https URLs only", () => {
    expect(validateFetchUrl("https://example.com/docs").href).toBe("https://example.com/docs");
    expect(() => validateFetchUrl("file:///etc/passwd")).toThrow(/Only http and https/);
    expect(() => validateFetchUrl("not a url")).toThrow(/Invalid URL/);
  });

  test("identifies private, loopback, link-local, and IPv4-mapped IPv6 addresses", () => {
    expect(isPrivateOrReservedIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("10.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIp("172.16.5.1")).toBe(true);
    expect(isPrivateOrReservedIp("192.168.1.1")).toBe(true);
    expect(isPrivateOrReservedIp("100.64.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("::1")).toBe(true);
    expect(isPrivateOrReservedIp("fc00::1")).toBe(true);
    expect(isPrivateOrReservedIp("fe80::1")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:7f00:1")).toBe(true);
    expect(isPrivateOrReservedIp("93.184.216.34")).toBe(false);
    expect(isPrivateOrReservedIp("2606:2800:220:1:248:1893:25c8:1946")).toBe(false);
  });

  test("blocks local hostnames, DNS resolving to private IPs, and private redirects unless allowPrivateNetwork is enabled", async () => {
    const unusedFetch = makeMockFetch(() => new Response("should not reach", { status: 200 }));

    await expect(
      fetchDocument("http://localhost:3000/api", DEFAULT_WEB_TOOLS_CONFIG.fetch, {
        fetchFn: unusedFetch,
        lookupFn: publicLookup,
      }),
    ).rejects.toThrow(/Blocked local or private network host/);

    await expect(
      fetchDocument("http://127.0.0.1:8080/", DEFAULT_WEB_TOOLS_CONFIG.fetch, {
        fetchFn: unusedFetch,
        lookupFn: publicLookup,
      }),
    ).rejects.toThrow(/Blocked private or reserved IP/);

    await expect(
      fetchDocument("https://rebind.example.com/", DEFAULT_WEB_TOOLS_CONFIG.fetch, {
        fetchFn: unusedFetch,
        lookupFn: async () => [{ address: "169.254.169.254", family: 4 }],
      }),
    ).rejects.toThrow(/resolving to private or reserved IP/);

    // Redirect hop to private IP must be blocked before fetching the redirect target
    let targetHit = false;
    await expect(
      fetchDocument("https://public.example.com/start", DEFAULT_WEB_TOOLS_CONFIG.fetch, {
        lookupFn: publicLookup,
        fetchFn: makeMockFetch((url) => {
          if (url === "https://public.example.com/start") {
            return new Response(null, {
              status: 302,
              headers: { Location: "http://127.0.0.1/secret" },
            });
          }
          targetHit = true;
          return new Response("secret", { status: 200 });
        }),
      }),
    ).rejects.toThrow(/Blocked private or reserved IP/);
    expect(targetHit).toBe(false);

    // Explicitly enabling allowPrivateNetwork permits localhost
    const allowed = await fetchDocument(
      "http://localhost:3000/ok",
      { ...DEFAULT_WEB_TOOLS_CONFIG.fetch, allowPrivateNetwork: true },
      {
        fetchFn: makeMockFetch(
          () =>
            new Response("# Local OK", {
              status: 200,
              headers: { "Content-Type": "text/markdown" },
            }),
        ),
      },
    );
    expect(allowed.body).toBe("# Local OK");
  });

  test("follows public redirects up to limit and rejects redirect loops", async () => {
    const doc = await fetchDocument("https://a.example.com/1", DEFAULT_WEB_TOOLS_CONFIG.fetch, {
      lookupFn: publicLookup,
      fetchFn: makeMockFetch((url) => {
        if (url === "https://a.example.com/1") {
          return new Response(null, { status: 301, headers: { Location: "/2" } });
        }
        return new Response("# Final", {
          status: 200,
          headers: { "Content-Type": "text/markdown" },
        });
      }),
    });
    expect(doc.finalUrl).toBe("https://a.example.com/2");

    await expect(
      fetchDocument("https://loop.example.com/0", DEFAULT_WEB_TOOLS_CONFIG.fetch, {
        lookupFn: publicLookup,
        fetchFn: makeMockFetch(
          () => new Response(null, { status: 302, headers: { Location: "/next" } }),
        ),
      }),
    ).rejects.toThrow(/Too many redirects/);
  });

  test("prefers text/markdown content negotiation and extracts YAML frontmatter title", async () => {
    let sentAccept = "";
    const doc = await fetchDocument(
      "https://docs.example.com/guide",
      DEFAULT_WEB_TOOLS_CONFIG.fetch,
      {
        lookupFn: publicLookup,
        fetchFn: makeMockFetch((_url, init) => {
          sentAccept = new Headers(init?.headers).get("accept") ?? "";
          return new Response(
            '---\ntitle: "Cloudflare Workers"\ndescription: Docs\n---\n\n## Overview\n\nClean **Markdown** body.\n',
            {
              status: 200,
              headers: { "Content-Type": "text/markdown; charset=utf-8" },
            },
          );
        }),
      },
    );

    expect(sentAccept.startsWith("text/markdown")).toBe(true);
    const extracted = await extractMarkdownDocument(doc);
    expect(extracted.title).toBe("Cloudflare Workers");
    expect(extracted.source).toBe("markdown");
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

  test("fails fast on JS-rendered empty SPA shells with neutral error", async () => {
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
    ).rejects.toThrow(/JavaScript rendering.*requires a browser/i);
  });

  test("fails fast on Cloudflare challenge pages (HTTP 200 or 403) with neutral error", async () => {
    await expect(
      fetchDocument("https://cf.example.com", DEFAULT_WEB_TOOLS_CONFIG.fetch, {
        lookupFn: publicLookup,
        fetchFn: makeMockFetch(
          () =>
            new Response(
              `<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={};</script><script src="/cdn-cgi/challenge-platform/h/b/orchestrate"></script></body></html>`,
              { status: 200, headers: { "Content-Type": "text/html" } },
            ),
        ),
      }),
    ).rejects.toThrow(/Cloudflare challenge.*requires a browser/i);

    await expect(
      fetchDocument("https://cf403.example.com", DEFAULT_WEB_TOOLS_CONFIG.fetch, {
        lookupFn: publicLookup,
        fetchFn: makeMockFetch(
          () =>
            new Response("denied", {
              status: 403,
              headers: { "cf-mitigated": "challenge" },
            }),
        ),
      }),
    ).rejects.toThrow(/Cloudflare challenge.*requires a browser/i);
  });

  test("enforces maxBytes limit and rejects binary media types", async () => {
    await expect(
      fetchDocument(
        "https://big.example.com",
        { ...DEFAULT_WEB_TOOLS_CONFIG.fetch, maxBytes: 16 },
        {
          lookupFn: publicLookup,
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
        lookupFn: publicLookup,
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

  test("strips inline base64 data URIs while preserving ZWJ emoji, truncates head with temp file, and closes indented code fences", () => {
    const cleaned = cleanMarkdown(
      "Before\u200B 👨‍👩‍👧‍👦 ![Logo](data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==) and raw data:image/svg+xml;base64,PHN2Zz4= after.\n\n\n\nEnd.",
    );
    expect(cleaned).toBe("Before 👨‍👩‍👧‍👦 [Logo] and raw  after.\n\nEnd.");

    const indentedFence = "Intro\n\n  ```ts\n" + "const x = 1;\n".repeat(30) + "  ```\n\nFooter";
    const truncated = truncateMarkdownSafely(indentedFence, { maxBytes: 120 });
    try {
      expect(truncated.truncated).toBe(true);
      expect(truncated.truncatedBy).toBe("bytes");
      expect(truncated.fullOutputPath).toBeDefined();
      if (truncated.fullOutputPath) {
        expect(existsSync(truncated.fullOutputPath)).toBe(true);
        expect(readFileSync(truncated.fullOutputPath, "utf8")).toBe(indentedFence);
      }
      expect(truncated.markdown).toContain("```");
      expect(truncated.markdown).toContain("[Showing lines 1-");
      expect(truncated.markdown).toContain("(120B limit)");
      expect(truncated.markdown).toContain(`Full output: ${truncated.fullOutputPath}]`);
      const fenceLines = truncated.markdown
        .split("\n")
        .filter((line) => /^[ \t]{0,3}```/.test(line));
      expect(fenceLines.length % 2).toBe(0);
    } finally {
      if (truncated.fullOutputPath) {
        rmSync(truncated.fullOutputPath, { force: true });
      }
    }
  });

  test("truncates by line limit and slices oversized first line on UTF-8 boundaries", () => {
    const manyLines = Array.from({ length: 10 }, (_, idx) => `Line ${idx + 1}`).join("\n");
    const byLines = truncateMarkdownSafely(manyLines, {
      maxLines: 3,
      maxBytes: 10_000,
      writeFullOutput: () => "/tmp/pi-lines.md",
    });
    expect(byLines.truncated).toBe(true);
    expect(byLines.truncatedBy).toBe("lines");
    expect(byLines.outputLines).toBe(3);
    expect(byLines.markdown).toBe(
      "Line 1\nLine 2\nLine 3\n\n[Showing lines 1-3 of 10. Full output: /tmp/pi-lines.md]",
    );

    const longFirstLine = "你好世界".repeat(10);
    const byFirstLine = truncateMarkdownSafely(longFirstLine, {
      maxBytes: 10,
      writeFullOutput: () => "/tmp/pi-first-line.md",
    });
    expect(byFirstLine.truncated).toBe(true);
    expect(byFirstLine.truncatedBy).toBe("bytes");
    expect(byFirstLine.markdown).toContain("你好世");
    expect(byFirstLine.markdown).not.toContain("\uFFFD");
    expect(byFirstLine.markdown).toContain("Line 1 exceeds 10B limit");
    expect(byFirstLine.markdown).toContain("Full output: /tmp/pi-first-line.md");
  });
});
