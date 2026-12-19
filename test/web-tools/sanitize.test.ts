import { describe, expect, test } from "bun:test";
import { array, assert, constantFrom, property } from "fast-check";
import {
  cleanSearchUrl,
  normalizeDomainEntry,
  sanitizeSearchResponse,
  sanitizeSearchText,
} from "@/web-tools/search-sanitize.ts";

describe("alpha/search output sanitization", () => {
  test("removes PUA citation blocks, CJK brackets, wordlim tags (with or without colon), turn ref IDs, and zero-width chars", () => {
    const dirty =
      "Hello\u200B world \uE200cite\uE202turn0search0\uE202turn0search2\uE201! " +
      "See【1†source】 [wordlim: 200] [wordlim 150] [turn1fetch3] \uE203extra\uFEFF.\n\n\n\nSecond paragraph.";

    expect(sanitizeSearchText(dirty)).toBe("Hello world! See extra.\n\nSecond paragraph.");
  });

  test("cleans tracking query parameters and deduplicates URLs", () => {
    expect(cleanSearchUrl("https://example.com/a?utm_source=openai&id=42&fbclid=xyz")).toBe(
      "https://example.com/a?id=42",
    );
    expect(cleanSearchUrl("javascript:alert(1)")).toBeUndefined();

    const sanitized = sanitizeSearchResponse({
      encrypted_output: "secret_ciphertext",
      output: "Summary text [wordlim 150]",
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
      output: "Summary text",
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

  test("property: sanitizeSearchText is idempotent and leaves zero PUA / zero-width / wordlim / turn refs", () => {
    const specialTokenArb = constantFrom(
      "\uE200cite\uE202turn0search0\uE201",
      "\uE200navlist\uE202item\uE201",
      "\uE205",
      "【3:2†source】",
      "[wordlim 200]",
      "[wordlim: 200]",
      "[turn0search1]",
      "turn2fetch4",
      "\u200B",
      "\uFEFF",
      "plain text",
      "\n\n\n",
    );

    assert(
      property(array(specialTokenArb, { minLength: 0, maxLength: 20 }), (tokens) => {
        const input = tokens.join(" ");
        const once = sanitizeSearchText(input);
        const twice = sanitizeSearchText(once);
        expect(twice).toBe(once);
        expect(once).not.toMatch(/[\uE000-\uF8FF]/);
        expect(once).not.toMatch(/[\u200B-\u200D\uFEFF\u2060\u00AD]/);
        expect(once).not.toMatch(/\[wordlim:?\s*\d+\]/i);
        expect(once).not.toMatch(/turn\d+(?:search|fetch|view|academia|news|image)\d+/);
        expect(once).not.toMatch(/【\d+(?::\d+)?†[^】]*】/);
      }),
    );
  });
});
