import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  DEFAULT_WEB_TOOLS_CONFIG,
  loadWebToolsConfig,
  parseWebToolsConfig,
} from "@/web-tools/config.ts";

describe("web-tools config parsing & loading", () => {
  test("parses full valid config without hardcoded models", () => {
    const result = parseWebToolsConfig({
      search: {
        model: "gpt-6-luna",
        contextSize: "high",
        maxOutputTokens: 12_000,
        timeoutMs: 45_000,
        codexVersion: "0.180.0",
      },
      fetch: {
        timeoutMs: 20_000,
        maxBytes: 2_000_000,
        allowPrivateNetwork: true,
      },
    });

    expect(result).toEqual({
      ok: true,
      config: {
        search: {
          model: "gpt-6-luna",
          contextSize: "high",
          maxOutputTokens: 12_000,
          timeoutMs: 45_000,
          codexVersion: "0.180.0",
        },
        fetch: {
          timeoutMs: 20_000,
          maxBytes: 2_000_000,
          allowPrivateNetwork: true,
        },
      },
    });
  });

  test("rejects invalid field types", () => {
    expect(parseWebToolsConfig("bad").ok).toBe(false);
    expect(parseWebToolsConfig({ search: { maxOutputTokens: 0 } }).ok).toBe(false);
    expect(parseWebToolsConfig({ search: { model: "   " } }).ok).toBe(false);
    expect(parseWebToolsConfig({ search: { contextSize: "extreme" } }).ok).toBe(false);
    expect(parseWebToolsConfig({ fetch: { maxBytes: -1 } }).ok).toBe(false);
    expect(parseWebToolsConfig({ fetch: { allowPrivateNetwork: "true" } }).ok).toBe(false);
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
