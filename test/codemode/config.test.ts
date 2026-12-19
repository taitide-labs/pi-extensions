import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "bun:test";
import {
  comparePatternSpecificity,
  DEFAULT_CATALOG_CONFIG,
  loadCodemodeCatalogConfig,
  matchesToolPattern,
  parseCodemodeCatalogConfig,
} from "@/codemode/config.ts";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-codemode-config-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("codemode catalog config loading", () => {
  it("returns absent status silently when config file does not exist", () => {
    const dir = createTempDir();
    const result = loadCodemodeCatalogConfig(join(dir, "codemode.json"));
    expect(result).toEqual({ status: "absent", config: DEFAULT_CATALOG_CONFIG });
  });

  it("loads valid config and fills omitted defaults", () => {
    const dir = createTempDir();
    const configPath = join(dir, "codemode.json");
    writeFileSync(
      configPath,
      JSON.stringify({
        namespaces: {
          fs: { description: "File editing", display: "collapse", tools: ["edit", "write"] },
          github: { description: "GitHub API server" },
        },
        tools: {
          "mcp__github__list_*": { display: "inline" },
        },
      }),
      "utf8",
    );

    const result = loadCodemodeCatalogConfig(configPath);
    expect(result.status).toBe("valid");
    if (result.status === "valid") {
      expect(result.config.maxNamespaceToolNames).toBe(20);
      expect(result.config.defaultDisplay).toBeUndefined();
      expect(result.config.namespaces.fs?.tools).toEqual(["edit", "write"]);
      expect(result.config.namespaces.github?.description).toBe("GitHub API server");
      expect(result.config.tools["mcp__github__list_*"]?.display).toBe("inline");
    }
  });

  it("returns invalid status with actionable error and falls back to default config on broken JSON", () => {
    const dir = createTempDir();
    const configPath = join(dir, "codemode.json");
    writeFileSync(configPath, "{ not valid json", "utf8");

    const result = loadCodemodeCatalogConfig(configPath);
    expect(result.status).toBe("invalid");
    expect(result.config).toEqual(DEFAULT_CATALOG_CONFIG);
    if (result.status === "invalid") {
      expect(result.path).toBe(configPath);
      expect(result.error).toContain("Invalid JSON");
    }
  });

  it("accepts hide and direct display modes across defaultDisplay, namespaces, and tools", () => {
    const parsed = parseCodemodeCatalogConfig({
      defaultDisplay: "hide",
      namespaces: {
        shell: { description: "Shell", display: "direct", tools: ["bash"] },
        noisy: { display: "hide", tools: ["bg_*"] },
      },
      tools: {
        read: { display: "inline" },
        write: { display: "collapse" },
        edit: { display: "hide" },
        subagent: { display: "direct" },
      },
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.config.defaultDisplay).toBe("hide");
      expect(parsed.config.namespaces.shell?.display).toBe("direct");
      expect(parsed.config.namespaces.noisy?.display).toBe("hide");
      expect(parsed.config.tools.edit?.display).toBe("hide");
      expect(parsed.config.tools.subagent?.display).toBe("direct");
    }
  });

  it("returns invalid status on schema violations and never throws", () => {
    expect(parseCodemodeCatalogConfig({ maxNamespaceToolNames: -1 }).ok).toBe(false);
    const badDefault = parseCodemodeCatalogConfig({ defaultDisplay: "hidden" });
    expect(badDefault.ok).toBe(false);
    if (!badDefault.ok) {
      expect(badDefault.error).toContain('"hide"');
      expect(badDefault.error).toContain('"direct"');
    }
    expect(parseCodemodeCatalogConfig({ tools: { edit: { display: "bad" } } }).ok).toBe(false);
    expect(parseCodemodeCatalogConfig({ namespaces: { fs: { tools: [""] } } }).ok).toBe(false);

    fc.assert(
      fc.property(fc.jsonValue(), (arbitrary) => {
        const parsed = parseCodemodeCatalogConfig(arbitrary);
        expect(typeof parsed.ok).toBe("boolean");
      }),
      { numRuns: 100 },
    );
  });
});

describe("tool wildcard matching and specificity", () => {
  it("matches exact names and * glob patterns without regex injection", () => {
    expect(matchesToolPattern("edit", "edit")).toBe(true);
    expect(matchesToolPattern("edit", "edit_file")).toBe(false);
    expect(matchesToolPattern("jira_*", "jira_create_issue")).toBe(true);
    expect(matchesToolPattern("mcp__github__*", "mcp__github__list_issues")).toBe(true);
    expect(matchesToolPattern("mcp__github__*", "mcp__git__status")).toBe(false);
    expect(matchesToolPattern("a.b*", "aXb")).toBe(false);
    expect(matchesToolPattern("a.b*", "a.b_test")).toBe(true);
  });

  it("orders exact patterns before more specific globs before broader globs", () => {
    const patterns = ["*", "mcp__*", "mcp__github__*", "mcp__github__list_issues"];
    const sorted = patterns.toSorted((a, b) => comparePatternSpecificity(a, b));
    expect(sorted).toEqual(["mcp__github__list_issues", "mcp__github__*", "mcp__*", "*"]);
  });
});
