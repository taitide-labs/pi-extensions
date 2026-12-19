import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import {
  filterModelEntries,
  resolveEnabledModels,
} from "@/bg-bash/skills/subagent/scripts/list-models.ts";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-subagent-models-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("subagent list-models script", () => {
  test("prefers project enabledModels over global settings and filters by search", () => {
    const cwd = createTempDir();
    const agentDir = createTempDir();

    writeFileSync(
      join(agentDir, "settings.json"),
      JSON.stringify({ enabledModels: ["deepseek/deepseek-flash", "openai-codex/gpt-6-luna"] }),
      "utf8",
    );
    expect(resolveEnabledModels(cwd, agentDir)).toEqual([
      "deepseek/deepseek-flash",
      "openai-codex/gpt-6-luna",
    ]);

    mkdirSync(join(cwd, ".pi"), { recursive: true });
    writeFileSync(
      join(cwd, ".pi", "settings.json"),
      JSON.stringify({ enabledModels: ["google-custom/gemini-4-neon-high"] }),
      "utf8",
    );
    expect(resolveEnabledModels(cwd, agentDir)).toEqual(["google-custom/gemini-4-neon-high"]);

    expect(
      filterModelEntries(["deepseek/deepseek-flash", "google-custom/gemini-4-neon-high"], "GEMINI"),
    ).toEqual(["google-custom/gemini-4-neon-high"]);
  });

  test("returns undefined when enabledModels is absent or empty", () => {
    const cwd = createTempDir();
    const agentDir = createTempDir();
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ enabledModels: [] }), "utf8");
    expect(resolveEnabledModels(cwd, agentDir)).toBeUndefined();
  });

  test("runs directly as an executable bun script", () => {
    const cwd = createTempDir();
    const agentDir = createTempDir();
    writeFileSync(
      join(agentDir, "settings.json"),
      JSON.stringify({
        enabledModels: ["deepseek/deepseek-flash", "openai-codex/gpt-6-luna"],
      }),
      "utf8",
    );

    const scriptPath = join(
      process.cwd(),
      "extensions/bg-bash/skills/subagent/scripts/list-models.ts",
    );
    const proc = Bun.spawnSync([scriptPath, "luna"], {
      cwd,
      env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(proc.exitCode).toBe(0);
    expect(proc.stdout.toString().trim()).toBe("openai-codex/gpt-6-luna");
  });
});
