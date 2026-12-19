import { describe, expect, test } from "bun:test";
import { array, assert, constantFrom, property } from "fast-check";
import {
  cleanSearchUrl,
  normalizeDomainEntry,
  sanitizeSearchResponse,
  sanitizeSearchText,
} from "@/web-tools/search-sanitize.ts";

describe("alpha/search output sanitization", () => {
  test("surgically strips OpenAI protocol markers and invisible junk without touching code, indentation, or punctuation", () => {
    const dirty =
      "Oxlint (https://oxc.rs)\n" +
      "\uE200cite\uE202turn0search0\uE202turn0search2\uE201 [wordlim: 200] Crawled: yesterday; " +
      "run `oxlint --type-aware -c .oxlintrc.json` and `git add .`.\n\n" +
      "# Heading \u200B\n\n" +
      '```json\n{\n  "options": {\n    "typeAware": true\n  }\n}\n```\n\n' +
      "  * nested item with ZWJ emoji 👨‍👩‍👧‍👦 and \uE203cited span\uE204【1:2†source】\uFEFF\n\n\n\n" +
      "Discussion of turn0search0 literal stays intact.";

    expect(sanitizeSearchText(dirty)).toBe(
      "Oxlint (https://oxc.rs)\n" +
        "Crawled: yesterday; run `oxlint --type-aware -c .oxlintrc.json` and `git add .`.\n\n" +
        "# Heading\n\n" +
        '```json\n{\n  "options": {\n    "typeAware": true\n  }\n}\n```\n\n' +
        "  * nested item with ZWJ emoji 👨‍👩‍👧‍👦 and cited span\n\n" +
        "Discussion of turn0search0 literal stays intact.",
    );
  });

  test("preserves non-OpenAI PUA glyphs such as icon fonts", () => {
    const withNerdFontIcon = "Branch \uE0A0 main";
    expect(sanitizeSearchText(withNerdFontIcon)).toBe("Branch \uE0A0 main");
  });

  test("strips tracking query params from inline links in output without mutating clean URLs", () => {
    const dirty =
      "Read [Holiday Promo](https://help.openai.com/en/articles/20001753?utm_source=openai) and " +
      "(https://example.com/a?id=42&utm_source=openai&fbclid=xyz). " +
      "Wiki: [Rust](https://en.wikipedia.org/wiki/Rust_(programming_language)?utm_source=openai). " +
      "Untouched: https://example.com?ref=main and https://example.com.";

    expect(sanitizeSearchText(dirty)).toBe(
      "Read [Holiday Promo](https://help.openai.com/en/articles/20001753) and " +
        "(https://example.com/a?id=42). " +
        "Wiki: [Rust](https://en.wikipedia.org/wiki/Rust_(programming_language)). " +
        "Untouched: https://example.com?ref=main and https://example.com.",
    );
  });

  test("cleans unambiguous tracking parameters without breaking functional params like ref", () => {
    expect(
      cleanSearchUrl(
        "https://example.com/a?utm_source=openai&utm_id=1&id=42&fbclid=xyz&trk=pulse&srsltid=abc&mc_cid=9",
      ),
    ).toBe("https://example.com/a?id=42");
    expect(
      cleanSearchUrl("https://api.github.com/repos/org/repo/contents/README.md?ref=main"),
    ).toBe("https://api.github.com/repos/org/repo/contents/README.md?ref=main");
    expect(cleanSearchUrl("javascript:alert(1)")).toBeUndefined();

    const sanitized = sanitizeSearchResponse({
      encrypted_output: "secret_ciphertext",
      output: "Summary text [Doc](https://example.com/doc?utm_source=openai) [wordlim 150]",
      results: [
        {
          type: "text_result",
          ref_id: "turn0search0",
          title: "Doc A",
          url: "https://example.com/doc?utm_source=openai",
          snippet: "Snippet A \uE200cite\uE201",
        },
        {
          type: "text_result",
          title: "Duplicate Doc A",
          url: "https://example.com/doc",
          snippet: "Duplicate",
        },
        {
          type: "image_result",
          url: "https://example.com/pic.png",
        },
      ],
    });

    expect(sanitized).toEqual({
      output: "Summary text [Doc](https://example.com/doc)",
      items: [
        {
          title: "Doc A",
          url: "https://example.com/doc",
          snippet: "Snippet A",
        },
      ],
    });
  });

  test("normalizes domain filter inputs", () => {
    expect(normalizeDomainEntry("https://Docs.Rs/tokio/latest")).toBe("docs.rs");
    expect(normalizeDomainEntry("github.com:443/org")).toBe("github.com");
    expect(normalizeDomainEntry("localhost")).toBeUndefined();
  });

  test("property: sanitizeSearchText is idempotent and leaves zero OpenAI protocol markers or tracking params", () => {
    const specialTokenArb = constantFrom(
      "\uE200cite\uE202turn0search0\uE201",
      "\uE200navlist\uE202item\uE201",
      "\uE203quoted\uE204",
      "【3:2†source】",
      "[wordlim 200]",
      "[wordlim: 200]",
      "\u200B",
      "\uFEFF",
      "[link](https://example.com/p?utm_source=openai&id=1)",
      "https://example.com/q?fbclid=abc",
      "oxlint -c .oxlintrc.json",
      "  indented line",
      "\n\n\n",
    );

    assert(
      property(array(specialTokenArb, { minLength: 0, maxLength: 20 }), (tokens) => {
        const input = tokens.join(" ");
        const once = sanitizeSearchText(input);
        const twice = sanitizeSearchText(once);
        expect(twice).toBe(once);
        expect(once).not.toMatch(/\uE200[\w-]+(?:\uE202[^\uE201\uE202\n]*)*\uE201/);
        expect(once).not.toMatch(/[\uE203\uE204]/);
        expect(once).not.toMatch(/[\u200B\uFEFF\u2060\u00AD]/);
        expect(once).not.toMatch(/\[wordlim:?\s*\d+\]/i);
        expect(once).not.toMatch(/【\d+(?::\d+)?†[^】\n]*】/);
        expect(once).not.toContain("utm_source=");
        expect(once).not.toContain("fbclid=");
      }),
    );
  });
});
