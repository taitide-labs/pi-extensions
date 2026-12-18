import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxAssistantMessage,
  getCurrentSystemPrompt,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { registerFauxProvider } from "@earendil-works/pi-ai/compat";
import {
  createAgentSession,
  DefaultResourceLoader,
  type ExtensionAPI,
  type ExtensionContext,
  type ExtensionFactory,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, mock } from "bun:test";
import { createKnowledgeCutoffExtension } from "@/knowledge-cutoff/index.ts";
import { loadPackageExtensions, runPiCliAcceptance } from "../helpers/extension-loader.ts";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-knowledge-cutoff-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function requireModel(provider: ReturnType<typeof registerFauxProvider>, id: string) {
  const model = provider.getModel(id);
  if (!model) {
    throw new Error(`Expected faux model ${id}`);
  }
  return model;
}

async function createMultiModelSession(
  cwd: string,
  agentDir: string,
  extensionFactory: ExtensionFactory,
) {
  const settingsManager = SettingsManager.inMemory({});
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    extensionFactories: [extensionFactory],
  });
  await resourceLoader.reload();

  const provider = registerFauxProvider({
    models: [
      { id: "claude-opus-4-6", name: "Claude Opus 4.6" },
      { id: "gpt-5.4", name: "GPT 5.4" },
      { id: "unmapped-model", name: "Unmapped Model" },
    ],
  });
  const initialModel = requireModel(provider, "claude-opus-4-6");

  const { session } = await createAgentSession({
    cwd,
    agentDir,
    model: initialModel,
    thinkingLevel: "off",
    resourceLoader,
    sessionManager: SessionManager.inMemory(cwd),
    settingsManager,
  });
  session.modelRuntime.registerProvider(initialModel.provider, {
    baseUrl: initialModel.baseUrl,
    apiKey: "faux-key",
    api: provider.api,
    models: provider.models.map((registeredModel) => ({
      id: registeredModel.id,
      name: registeredModel.name,
      api: registeredModel.api,
      reasoning: registeredModel.reasoning,
      input: registeredModel.input,
      cost: registeredModel.cost,
      contextWindow: registeredModel.contextWindow,
      maxTokens: registeredModel.maxTokens,
      baseUrl: registeredModel.baseUrl,
    })),
  });
  await session.modelRuntime.setRuntimeApiKey(initialModel.provider, "faux-key");

  return { session, provider };
}

describe("knowledge-cutoff extension end-to-end", () => {
  it("injects knowledge_cutoff, preserves cache across turns, follows model switches, and freezes config", async () => {
    const cwd = createTempDir();
    const agentDir = createTempDir();
    const configPath = join(agentDir, "knowledge-cutoff.json");
    writeFileSync(
      configPath,
      JSON.stringify({
        models: {
          "claude-opus-4-6": "2026-03",
          "gpt-5.*": "2025-10",
        },
      }),
      "utf8",
    );

    const { session, provider } = await createMultiModelSession(
      cwd,
      agentDir,
      createKnowledgeCutoffExtension({ configPath }),
    );

    const seenSystemPrompts: string[] = [];
    const seenSystemMessageCounts: number[] = [];

    provider.setResponses([
      (context: TranscriptContext) => {
        seenSystemPrompts.push(getCurrentSystemPrompt(context.messages) ?? "");
        seenSystemMessageCounts.push(
          context.messages.filter((message) => message.role === "system").length,
        );
        return fauxAssistantMessage("turn 1");
      },
      (context: TranscriptContext) => {
        seenSystemPrompts.push(getCurrentSystemPrompt(context.messages) ?? "");
        seenSystemMessageCounts.push(
          context.messages.filter((message) => message.role === "system").length,
        );
        return fauxAssistantMessage("turn 2");
      },
      (context: TranscriptContext) => {
        seenSystemPrompts.push(getCurrentSystemPrompt(context.messages) ?? "");
        seenSystemMessageCounts.push(
          context.messages.filter((message) => message.role === "system").length,
        );
        return fauxAssistantMessage("turn 3");
      },
      (context: TranscriptContext) => {
        seenSystemPrompts.push(getCurrentSystemPrompt(context.messages) ?? "");
        seenSystemMessageCounts.push(
          context.messages.filter((message) => message.role === "system").length,
        );
        return fauxAssistantMessage("turn 4");
      },
    ]);

    try {
      await session.prompt("turn 1 on claude-opus-4-6");

      // Modifying config on disk mid-session must not take effect until next session.
      writeFileSync(
        configPath,
        JSON.stringify({ models: { "claude-opus-4-6": "2099-12" } }),
        "utf8",
      );
      await session.prompt("turn 2 still on claude-opus-4-6");

      await session.setModel(requireModel(provider, "gpt-5.4"));
      await session.prompt("turn 3 on gpt-5.4");

      await session.setModel(requireModel(provider, "unmapped-model"));
      await session.prompt("turn 4 on unmapped-model");

      expect(seenSystemPrompts[0]).toContain("<knowledge_cutoff>\n2026-03\n</knowledge_cutoff>");
      expect(seenSystemPrompts[1]).toBe(seenSystemPrompts[0]);
      expect(seenSystemPrompts[2]).toContain("<knowledge_cutoff>\n2025-10\n</knowledge_cutoff>");
      expect(seenSystemPrompts[2]).not.toContain("2026-03");
      expect(seenSystemPrompts[3]).not.toContain("<knowledge_cutoff>");

      // Turn 2 must emit no system patch; turns 3 & 4 patch because the model changed.
      expect(seenSystemMessageCounts).toEqual([1, 1, 2, 3]);
    } finally {
      session.dispose();
      provider.unregister();
    }
  });

  it("silently skips injection when config file is absent", async () => {
    const cwd = createTempDir();
    const agentDir = createTempDir();
    const { session, provider } = await createMultiModelSession(
      cwd,
      agentDir,
      createKnowledgeCutoffExtension({ configPath: join(agentDir, "knowledge-cutoff.json") }),
    );

    let capturedPrompt = "";
    provider.setResponses([
      (context: TranscriptContext) => {
        capturedPrompt = getCurrentSystemPrompt(context.messages) ?? "";
        return fauxAssistantMessage("ok");
      },
    ]);

    try {
      await session.prompt("hello");
      expect(capturedPrompt).not.toContain("<knowledge_cutoff>");
    } finally {
      session.dispose();
      provider.unregister();
    }
  });

  it("notifies once with a warning and skips injection when config file is invalid", () => {
    const dir = createTempDir();
    const configPath = join(dir, "knowledge-cutoff.json");
    writeFileSync(
      configPath,
      JSON.stringify({ models: { "claude-opus-4-6": "bad-date" } }),
      "utf8",
    );

    const handlers = new Map<string, Array<(...args: unknown[]) => unknown>>();
    const mockPi = {
      on(event: string, handler: (...args: unknown[]) => unknown) {
        const list = handlers.get(event) ?? [];
        list.push(handler);
        handlers.set(event, list);
      },
    } as unknown as ExtensionAPI;

    createKnowledgeCutoffExtension({ configPath })(mockPi);

    const notify = mock(() => {});
    const mockCtx = {
      model: { id: "claude-opus-4-6", provider: "anthropic" },
      ui: { notify },
    } as unknown as ExtensionContext;

    const sessionStartHandlers = handlers.get("session_start") ?? [];
    for (const handler of sessionStartHandlers) {
      handler({}, mockCtx);
    }

    const sections: Record<string, string> = {};
    const beforeAgentStartHandlers = handlers.get("before_agent_start") ?? [];
    for (const handler of beforeAgentStartHandlers) {
      handler({ systemPromptOptions: { sections, model: mockCtx.model } }, mockCtx);
    }

    expect(notify).toHaveBeenCalledTimes(1);
    expect(sections.knowledge_cutoff).toBeUndefined();
  });

  it("loads all package extensions cleanly via pi package loader and CLI", async () => {
    const cwd = createTempDir();
    const agentDir = createTempDir();

    const loaded = await loadPackageExtensions({
      cwd,
      agentDir,
      settings: {
        packages: [process.cwd()],
        extensions: ["-builtin:codemode"],
      },
    });

    const loadedPaths = loaded.extensions.map((ext) => ext.resolvedPath);
    const currentDateIndex = loadedPaths.findIndex((path) =>
      path.endsWith("extensions/current-date/index.ts"),
    );
    const knowledgeCutoffIndex = loadedPaths.findIndex((path) =>
      path.endsWith("extensions/knowledge-cutoff/index.ts"),
    );
    const codemodeIndex = loadedPaths.findIndex((path) =>
      path.endsWith("extensions/codemode/index.ts"),
    );

    expect(currentDateIndex).toBeGreaterThanOrEqual(0);
    expect(knowledgeCutoffIndex).toBeGreaterThan(currentDateIndex);
    expect(codemodeIndex).toBeGreaterThan(knowledgeCutoffIndex);

    runPiCliAcceptance({
      cwd,
      agentDir,
      settings: {
        packages: [process.cwd()],
        extensions: ["-builtin:codemode"],
      },
    });
  });
});
