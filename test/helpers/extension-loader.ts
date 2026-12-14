import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createCodemodeExtension as createUpstreamCodemodeExtension,
  DefaultResourceLoader,
  type InlineExtension,
  type LoadExtensionsResult,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { expect } from "bun:test";

export interface PackageExtensionLoadOptions {
  cwd: string;
  agentDir: string;
  settings?: Record<string, unknown>;
  extensionFactories?: InlineExtension[];
  additionalExtensionPaths?: string[];
  allowWarnings?: boolean;
}

export function createBuiltinCodemodeExtension(): InlineExtension {
  return {
    name: "codemode",
    factory: createUpstreamCodemodeExtension(),
    replaceable: true,
    builtin: true,
  };
}

export async function loadPackageExtensions(
  options: PackageExtensionLoadOptions,
): Promise<LoadExtensionsResult> {
  const settingsManager = SettingsManager.inMemory(options.settings ?? {});
  const resourceLoader = new DefaultResourceLoader({
    cwd: options.cwd,
    agentDir: options.agentDir,
    settingsManager,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    extensionFactories: options.extensionFactories,
    additionalExtensionPaths: options.additionalExtensionPaths,
  });
  await resourceLoader.reload();

  const loaded = resourceLoader.getExtensions();
  expect(loaded.errors).toEqual([]);
  if (!options.allowWarnings) {
    expect(loaded.warnings ?? []).toEqual([]);
  }
  return loaded;
}

export interface PiCliAcceptanceOptions {
  cwd: string;
  agentDir: string;
  settings: Record<string, unknown>;
  codemodeConfig?: Record<string, unknown>;
  allowExtensionWarnings?: boolean;
}

export interface PiCliAcceptanceResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  extensionErrors: string[];
  extensionWarnings: string[];
}

export function runPiCliAcceptance(options: PiCliAcceptanceOptions): PiCliAcceptanceResult {
  writeFileSync(
    join(options.agentDir, "settings.json"),
    `${JSON.stringify(options.settings, null, 2)}\n`,
    "utf8",
  );
  if (options.codemodeConfig !== undefined) {
    writeFileSync(
      join(options.agentDir, "codemode.json"),
      `${JSON.stringify(options.codemodeConfig, null, 2)}\n`,
      "utf8",
    );
  }

  const piBin = join(process.cwd(), "node_modules/.bin/pi");
  const proc = Bun.spawnSync([piBin, "--agent-dir", options.agentDir, "--help"], {
    cwd: options.cwd,
    env: {
      ...process.env,
      PI_OFFLINE: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
  });

  const stdout = proc.stdout.toString();
  const stderr = proc.stderr.toString();
  const lines = `${stdout}\n${stderr}`.split(/\r?\n/);

  const extensionErrors = lines.filter((line) => line.includes("Failed to load extension"));
  const extensionWarnings = lines.filter(
    (line) => line.includes("Warning: Extension package") || line.includes("[Extension issues]"),
  );

  expect(proc.exitCode).toBe(0);
  expect(extensionErrors).toEqual([]);
  if (!options.allowExtensionWarnings) {
    expect(extensionWarnings).toEqual([]);
  }

  return {
    exitCode: proc.exitCode,
    stdout,
    stderr,
    extensionErrors,
    extensionWarnings,
  };
}
