import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  DEFAULT_WEB_TOOLS_CONFIG,
  loadWebToolsConfig,
  parseModelSelector,
  parseWebToolsConfig,
} from "@/web-tools/config.ts";

describe("web-tools config parsing & loading", () => {
  test("parses full valid config without hardcoded models", () => {
    const result = parseWebToolsConfig({
      search: {
        model: "gpt-6-luna",
        maxOutputTokens: 5000,
        timeoutMs: 45_000,
        codexVersion: "0.120.0",
        autoSummary: {
          enabled: true,
          model: "openai-codex/gpt-6-luna:off",
          maxOutputTokens: 1200,
        },
      },
      fetch: {
        timeoutMs: 20_000,
        maxBytes: 2_000_000,
        maxChars: 25_000,
        allowPrivateNetwork: true,
        summaryModel: "anthropic/claude-haiku-4-5:low",
        summaryMaxOutputTokens: 1800,
      },
    });

    expect(result).toEqual({
      ok: true,
      config: {
        search: {
          model: "gpt-6-luna",
          maxOutputTokens: 5000,
          timeoutMs: 45_000,
          codexVersion: "0.120.0",
          autoSummary: {
            enabled: true,
            model: {
              kind: "explicit",
              provider: "openai-codex",
              id: "gpt-6-luna",
              thinkingLevel: "off",
            },
            maxOutputTokens: 1200,
          },
        },
        fetch: {
          timeoutMs: 20_000,
          maxBytes: 2_000_000,
          maxChars: 25_000,
          allowPrivateNetwork: true,
          summaryModel: {
            kind: "explicit",
            provider: "anthropic",
            id: "claude-haiku-4-5",
            thinkingLevel: "low",
          },
          summaryMaxOutputTokens: 1800,
        },
      },
    });
  });

  test("parses provider/model and current selectors with optional thinking suffix", () => {
    expect(parseModelSelector("openai-codex/gpt-6-luna", "field")).toEqual({
      ok: true,
      value: { kind: "explicit", provider: "openai-codex", id: "gpt-6-luna" },
    });
    expect(parseModelSelector("openrouter/openai/gpt-5:minimal", "field")).toEqual({
      ok: true,
      value: {
        kind: "explicit",
        provider: "openrouter",
        id: "openai/gpt-5",
        thinkingLevel: "minimal",
      },
    });
    expect(parseModelSelector("current", "field")).toEqual({
      ok: true,
      value: { kind: "current" },
    });
    expect(parseModelSelector("current:off", "field")).toEqual({
      ok: true,
      value: { kind: "current", thinkingLevel: "off" },
    });
    expect(parseModelSelector("current:low", "field")).toEqual({
      ok: true,
      value: { kind: "current", thinkingLevel: "low" },
    });
    expect(parseModelSelector("current:invalid", "field").ok).toBe(false);
    expect(parseModelSelector("invalid-without-slash", "field").ok).toBe(false);
  });

  test("rejects invalid field types", () => {
    expect(parseWebToolsConfig("bad").ok).toBe(false);
    expect(parseWebToolsConfig({ search: { maxOutputTokens: 0 } }).ok).toBe(false);
    expect(parseWebToolsConfig({ search: { model: "   " } }).ok).toBe(false);
    expect(parseWebToolsConfig({ fetch: { maxBytes: -1 } }).ok).toBe(false);
    expect(parseWebToolsConfig({ fetch: { allowPrivateNetwork: "true" } }).ok).toBe(false);
    expect(parseWebToolsConfig({ search: { autoSummary: { enabled: "yes" } } }).ok).toBe(false);
  });

  test("loads absent, valid, and invalid config files from disk", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-web-tools-cfg-"));
    try {
      const absentPath = join(dir, "missing.json");
      expect(loadWebToolsConfig(absentPath)).toEqual({
        status: "absent",
        path: absentPath,
        config: DEFAULT_WEB_TOOLS_CONFIG,
      });

      const validPath = join(dir, "valid.json");
      writeFileSync(validPath, JSON.stringify({ search: { model: "gpt-6-luna" } }), "utf8");
      const valid = loadWebToolsConfig(validPath);
      expect(valid.status).toBe("valid");
      expect(valid.config.search.model).toBe("gpt-6-luna");
      expect(valid.config.fetch.allowPrivateNetwork).toBe(false);

      const badJsonPath = join(dir, "bad.json");
      writeFileSync(badJsonPath, "{broken", "utf8");
      const badJson = loadWebToolsConfig(badJsonPath);
      expect(badJson.status).toBe("invalid");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
