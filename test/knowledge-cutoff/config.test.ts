import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "bun:test";
import * as fc from "fast-check";
import {
  DEFAULT_KNOWLEDGE_CUTOFF_CONFIG,
  loadKnowledgeCutoffConfig,
  parseKnowledgeCutoffConfig,
  resolveKnowledgeCutoff,
} from "@/knowledge-cutoff/config.ts";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-knowledge-cutoff-config-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("parseKnowledgeCutoffConfig", () => {
  it("accepts empty object and valid YYYY-MM model mappings", () => {
    expect(parseKnowledgeCutoffConfig({})).toEqual({
      ok: true,
      config: DEFAULT_KNOWLEDGE_CUTOFF_CONFIG,
    });

    expect(
      parseKnowledgeCutoffConfig({
        models: {
          " claude-opus-4-6 ": "2026-03",
          "openai/gpt-5.*": "2025-10",
        },
      }),
    ).toEqual({
      ok: true,
      config: {
        models: {
          "claude-opus-4-6": "2026-03",
          "openai/gpt-5.*": "2025-10",
        },
      },
    });
  });

  it("rejects non-object roots, invalid models container, empty/duplicate keys, and invalid month strings", () => {
    expect(parseKnowledgeCutoffConfig(null).ok).toBe(false);
    expect(parseKnowledgeCutoffConfig([]).ok).toBe(false);
    expect(parseKnowledgeCutoffConfig({ models: [] }).ok).toBe(false);
    expect(parseKnowledgeCutoffConfig({ models: { "  ": "2026-03" } }).ok).toBe(false);
    expect(
      parseKnowledgeCutoffConfig({
        models: {
          "gpt-5": "2025-10",
          " gpt-5 ": "2025-11",
        },
      }).ok,
    ).toBe(false);

    for (const invalidMonth of [
      "2026-00",
      "2026-13",
      "2026-3",
      "2026-03-01",
      "March 2026",
      " 2026-03 ",
      202603,
      null,
    ]) {
      const result = parseKnowledgeCutoffConfig({ models: { "claude-opus-4-6": invalidMonth } });
      expect(result.ok).toBe(false);
    }
  });

  it("round-trips any valid YYYY-MM month and model id", () => {
    fc.assert(
      fc.property(
        fc
          .string({ minLength: 1, maxLength: 32 })
          .filter((id) => id.trim() === id && !id.includes("*")),
        fc.integer({ min: 2000, max: 2099 }),
        fc.integer({ min: 1, max: 12 }),
        (modelId, year, month) => {
          const cutoff = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
          const parsed = parseKnowledgeCutoffConfig({ models: { [modelId]: cutoff } });
          expect(parsed.ok).toBe(true);
          if (parsed.ok) {
            expect(resolveKnowledgeCutoff({ id: modelId, provider: "test" }, parsed.config)).toBe(
              cutoff,
            );
          }
        },
      ),
    );
  });
});

describe("loadKnowledgeCutoffConfig", () => {
  it("returns absent when config file does not exist", () => {
    const dir = createTempDir();
    const result = loadKnowledgeCutoffConfig(join(dir, "knowledge-cutoff.json"));
    expect(result).toEqual({
      status: "absent",
      config: DEFAULT_KNOWLEDGE_CUTOFF_CONFIG,
    });
  });

  it("loads valid config file and rejects malformed JSON, invalid schema, or unreadable path", () => {
    const dir = createTempDir();
    const validPath = join(dir, "valid.json");
    writeFileSync(validPath, JSON.stringify({ models: { "claude-opus-4-6": "2026-03" } }), "utf8");
    expect(loadKnowledgeCutoffConfig(validPath)).toEqual({
      status: "valid",
      path: validPath,
      config: { models: { "claude-opus-4-6": "2026-03" } },
    });

    const badJsonPath = join(dir, "bad.json");
    writeFileSync(badJsonPath, "{not-json", "utf8");
    const badJson = loadKnowledgeCutoffConfig(badJsonPath);
    expect(badJson.status).toBe("invalid");

    const badSchemaPath = join(dir, "bad-schema.json");
    writeFileSync(
      badSchemaPath,
      JSON.stringify({ models: { "claude-opus-4-6": "2026-99" } }),
      "utf8",
    );
    const badSchema = loadKnowledgeCutoffConfig(badSchemaPath);
    expect(badSchema.status).toBe("invalid");

    const dirPath = join(dir, "subdir");
    mkdirSync(dirPath);
    const unreadable = loadKnowledgeCutoffConfig(dirPath);
    expect(unreadable.status).toBe("invalid");
  });
});

describe("resolveKnowledgeCutoff", () => {
  it("prefers exact provider/id over exact id over wildcard patterns", () => {
    const config = {
      models: {
        "*": "2024-01",
        "claude-*": "2025-06",
        "claude-opus-4-6": "2026-03",
        "anthropic/claude-opus-4-6": "2026-04",
      },
    };

    expect(resolveKnowledgeCutoff({ id: "claude-opus-4-6", provider: "anthropic" }, config)).toBe(
      "2026-04",
    );
    expect(resolveKnowledgeCutoff({ id: "claude-opus-4-6", provider: "bedrock" }, config)).toBe(
      "2026-03",
    );
    expect(resolveKnowledgeCutoff({ id: "claude-sonnet-4-6", provider: "anthropic" }, config)).toBe(
      "2025-06",
    );
    expect(resolveKnowledgeCutoff({ id: "other-model", provider: "openai" }, config)).toBe(
      "2024-01",
    );
  });

  it("ranks wildcard specificity by literal character count and supports provider-prefixed OpenRouter IDs", () => {
    const config = {
      models: {
        "anthropic/*": "2025-01",
        "claude-opus-*": "2026-03",
        "openrouter/anthropic/claude-opus-4-6": "2026-05",
        "anthropic/claude-opus-4-6": "2026-04",
      },
    };

    expect(resolveKnowledgeCutoff({ id: "claude-opus-4-6", provider: "anthropic" }, config)).toBe(
      "2026-04",
    );
    expect(resolveKnowledgeCutoff({ id: "claude-opus-4-7", provider: "anthropic" }, config)).toBe(
      "2026-03",
    );
    expect(
      resolveKnowledgeCutoff({ id: "anthropic/claude-opus-4-6", provider: "openrouter" }, config),
    ).toBe("2026-05");
    expect(
      resolveKnowledgeCutoff({ id: "anthropic/claude-opus-4-6", provider: "custom-proxy" }, config),
    ).toBe("2026-04");
  });

  it("escapes regex special characters in model patterns and returns undefined on miss", () => {
    const config = {
      models: {
        "gpt-5.4*": "2026-02",
      },
    };

    expect(resolveKnowledgeCutoff({ id: "gpt-5.4", provider: "openai" }, config)).toBe("2026-02");
    expect(resolveKnowledgeCutoff({ id: "gpt-5.4-mini", provider: "openai" }, config)).toBe(
      "2026-02",
    );
    expect(resolveKnowledgeCutoff({ id: "gpt-5X4", provider: "openai" }, config)).toBeUndefined();
    expect(resolveKnowledgeCutoff(undefined, config)).toBeUndefined();
  });
});
