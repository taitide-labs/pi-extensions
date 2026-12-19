#!/usr/bin/env bun

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function readEnabledModels(settingsPath: string): string[] | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(settingsPath, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const raw = Reflect.get(parsed, "enabledModels");
    if (!Array.isArray(raw)) return undefined;
    const entries = raw.filter(
      (item): item is string => typeof item === "string" && item.trim().length > 0,
    );
    return entries.length > 0 ? entries : undefined;
  } catch {
    return undefined;
  }
}

export function resolveEnabledModels(cwd: string, agentDir: string): string[] | undefined {
  return (
    readEnabledModels(join(cwd, ".pi", "settings.json")) ??
    readEnabledModels(join(agentDir, "settings.json"))
  );
}

export function filterModelEntries(entries: readonly string[], search?: string): string[] {
  if (!search) return [...entries];
  const needle = search.toLowerCase();
  return entries.filter((entry) => entry.toLowerCase().includes(needle));
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.includes("-h") || args.includes("--help")) {
    process.stdout.write(
      "Usage: list-models.ts [search]\n\nList enabled Pi models from settings.json, falling back to `pi --list-models [search]`.\n",
    );
    return;
  }

  const search = args[0];
  const agentDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
  const enabled = resolveEnabledModels(process.cwd(), agentDir);

  if (enabled) {
    const matched = filterModelEntries(enabled, search);
    if (matched.length === 0) {
      process.stdout.write(`No enabled models matching "${search ?? ""}"\n`);
      return;
    }
    process.stdout.write(`${matched.join("\n")}\n`);
    return;
  }

  const piArgs = search ? ["--list-models", search] : ["--list-models"];
  const result = spawnSync("pi", piArgs, { stdio: "inherit" });
  process.exitCode = result.status ?? 1;
}

if (import.meta.main) {
  main();
}
