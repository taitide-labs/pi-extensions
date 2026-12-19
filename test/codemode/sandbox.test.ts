import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxAssistantMessage,
  fauxToolCall,
  getCurrentSystemPrompt,
  getCurrentTools,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { registerFauxProvider } from "@earendil-works/pi-ai/compat";
import {
  createAgentSession,
  DefaultResourceLoader,
  type ExtensionFactory,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "bun:test";
import { createCodemodeWithDataExtension } from "@/codemode/index.ts";
import {
  createBuiltinCodemodeExtension,
  loadPackageExtensions,
  runPiCliAcceptance,
} from "../helpers/extension-loader.ts";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-codemode-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function createCodemodeOnlySession(
  cwd: string,
  agentDir: string,
  extensionFactory: ExtensionFactory = createCodemodeWithDataExtension({
    configPath: join(agentDir, "codemode.json"),
  }),
) {
  const settingsManager = SettingsManager.inMemory({
    defaultTools: ["+codemode"],
    codemode: { mode: "only", inlineBudget: 0 },
  });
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
    models: [{ id: "faux-model", name: "Faux Model" }],
  });

  const model = provider.getModel();
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    model,
    thinkingLevel: "off",
    resourceLoader,
    sessionManager: SessionManager.inMemory(cwd),
    settingsManager,
  });
  session.modelRuntime.registerProvider(model.provider, {
    baseUrl: model.baseUrl,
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
  await session.modelRuntime.setRuntimeApiKey(model.provider, "faux-key");

  return { session, provider };
}

describe("codemode extension end-to-end in QuickJS sandbox", () => {
  it("exposes only codemode to the model and writes unescaped multiline files via typed data entries", async () => {
    const cwd = createTempDir();
    const agentDir = createTempDir();
    const { session, provider } = await createCodemodeOnlySession(cwd, agentDir);

    const seenTools: string[][] = [];
    const seenPrompts: string[] = [];

    const complexFileContent = [
      "export const template = `hello ${name}\\n\\t\"double\" 'single'`;",
      "export const pattern = /\\d+\\s+\\\\foo/g;",
      "export const lineSep = 'line1\u2028line2\u2029line3';",
      "",
    ].join("\n");

    let turn = 0;
    provider.setResponses([
      (context: TranscriptContext) => {
        seenTools.push((getCurrentTools(context.messages) ?? []).map((t) => t.name));
        seenPrompts.push(getCurrentSystemPrompt(context.messages) ?? "");
        turn += 1;
        return fauxAssistantMessage([
          fauxToolCall("codemode", {
            data: [{ name: "nested/output.ts", value: complexFileContent }],
            code: [
              '// @options: {"max_output_tokens": 2000}',
              "const path = 'nested/output.ts';",
              "await tools.write({ path, content: data[path] });",
              "const written = await tools.read({ path });",
              "return { matched: written === data[path], length: written.length };",
            ].join("\n"),
          }),
        ]);
      },
      () => {
        turn += 1;
        return fauxAssistantMessage("done");
      },
    ]);

    try {
      await session.prompt("write the file");

      expect(turn).toBe(2);
      expect(seenTools[0]).toEqual(["codemode"]);
      expect(seenPrompts[0]).toContain("<codemode>");
      expect(seenPrompts[0]).toContain("### `write`");
      expect(seenPrompts[0]).toContain("### `read`");
      expect(seenPrompts[0]).toContain("### `edit`");
      expect(seenPrompts[0]).toContain("### `bash`");

      const diskContent = readFileSync(join(cwd, "nested/output.ts"), "utf8");
      expect(diskContent).toBe(complexFileContent);

      const toolResult = session.messages.find((m) => m.role === "toolResult");
      expect(toolResult).toBeDefined();
      if (toolResult && toolResult.role === "toolResult") {
        const text = toolResult.content
          .filter((b) => b.type === "text")
          .map((b) => b.text)
          .join("\n");
        expect(text).toContain("Script completed");
        expect(text).toContain('{"matched":true,"length":145}');
      }
    } finally {
      session.dispose();
      provider.unregister();
    }
  });

  it("keeps data defined as an empty object when omitted in a codemode call", async () => {
    const cwd = createTempDir();
    const agentDir = createTempDir();
    const { session, provider } = await createCodemodeOnlySession(cwd, agentDir);

    provider.setResponses([
      fauxAssistantMessage([
        fauxToolCall("codemode", {
          code: "return { type: typeof data, keys: Object.keys(data) };",
        }),
      ]),
      fauxAssistantMessage("done"),
    ]);

    try {
      await session.prompt("check data");

      const toolResult = session.messages.find((m) => m.role === "toolResult");
      expect(toolResult).toBeDefined();
      if (toolResult && toolResult.role === "toolResult") {
        const text = toolResult.content
          .filter((b) => b.type === "text")
          .map((b) => b.text)
          .join("\n");
        expect(text).toContain("Script completed");
        expect(text).toContain('{"type":"object","keys":[]}');
      }
    } finally {
      session.dispose();
      provider.unregister();
    }
  });

  it("collapses configured normal tools into a custom namespace and resolves them via api() in QuickJS", async () => {
    const cwd = createTempDir();
    const agentDir = createTempDir();
    const configPath = join(agentDir, "codemode.json");
    writeFileSync(
      configPath,
      JSON.stringify({
        namespaces: {
          fs: {
            description: "File writing and editing",
            display: "collapse",
            tools: ["edit", "write"],
          },
        },
      }),
      "utf8",
    );

    const { session, provider } = await createCodemodeOnlySession(
      cwd,
      agentDir,
      createCodemodeWithDataExtension({ configPath }),
    );

    const seenTools: string[][] = [];
    const seenPrompts: string[] = [];

    provider.setResponses([
      (context: TranscriptContext) => {
        seenTools.push((getCurrentTools(context.messages) ?? []).map((t) => t.name));
        seenPrompts.push(getCurrentSystemPrompt(context.messages) ?? "");
        return fauxAssistantMessage([
          fauxToolCall("codemode", {
            data: [
              { name: "path", value: "collapsed.txt" },
              { name: "content", value: "from-collapsed-ns" },
            ],
            code: [
              'const fsDocs = await api("fs");',
              'const editDoc = await api("edit");',
              "await tools.write({ path: data.path, content: data.content });",
              "return { hasEditInFs: fsDocs.includes('edit'), hasWriteInFs: fsDocs.includes('write'), hasEditDoc: editDoc.includes('edit') };",
            ].join("\n"),
          }),
        ]);
      },
      fauxAssistantMessage("done"),
    ]);

    try {
      await session.prompt("inspect fs and write");

      expect(seenTools[0]).toEqual(["codemode"]);
      expect(seenPrompts[0]).toContain("### `read`");
      expect(seenPrompts[0]).toContain("### `bash`");
      expect(seenPrompts[0]).not.toContain("### `edit`");
      expect(seenPrompts[0]).not.toContain("### `write`");
      expect(seenPrompts[0]).toContain("- fs: File writing and editing\n  - edit, write");

      expect(readFileSync(join(cwd, "collapsed.txt"), "utf8")).toBe("from-collapsed-ns");

      const toolResult = session.messages.find((m) => m.role === "toolResult");
      expect(toolResult).toBeDefined();
      if (toolResult && toolResult.role === "toolResult") {
        const text = toolResult.content
          .filter((b) => b.type === "text")
          .map((b) => b.text)
          .join("\n");
        expect(text).toContain("Script completed");
        expect(text).toContain('{"hasEditInFs":true,"hasWriteInFs":true,"hasEditDoc":true}');
      }
    } finally {
      session.dispose();
      provider.unregister();
    }
  });

  it("loads cleanly without warnings when builtin:codemode is disabled in settings", async () => {
    const cwd = createTempDir();
    const agentDir = createTempDir();
    const loaded = await loadPackageExtensions({
      cwd,
      agentDir,
      settings: {
        packages: [process.cwd()],
        extensions: ["-builtin:codemode"],
        defaultTools: ["+codemode"],
        codemode: { mode: "only", inlineBudget: 0 },
      },
      extensionFactories: [createBuiltinCodemodeExtension()],
    });

    const codemodeExtensions = loaded.extensions.filter((ext) => ext.tools.has("codemode"));
    expect(codemodeExtensions).toHaveLength(1);
    const registered = codemodeExtensions[0]?.tools.get("codemode");
    expect(registered).toBeDefined();
    if (!registered) {
      throw new Error("Expected codemode tool registration");
    }
    expect(registered.definition.constrainedSampling).toBe(false);
    expect(
      (registered.definition.parameters as { properties: Record<string, unknown> }).properties.data,
    ).toBeDefined();
  });

  it("reports a replacement warning when builtin:codemode remains enabled alongside this package", async () => {
    const cwd = createTempDir();
    const agentDir = createTempDir();
    const loaded = await loadPackageExtensions({
      cwd,
      agentDir,
      settings: {
        packages: [process.cwd()],
        defaultTools: ["+codemode"],
        codemode: { mode: "only", inlineBudget: 0 },
      },
      extensionFactories: [createBuiltinCodemodeExtension()],
      allowWarnings: true,
    });

    const codemodeExtensions = loaded.extensions.filter((ext) => ext.tools.has("codemode"));
    expect(codemodeExtensions).toHaveLength(1);
    expect(loaded.warnings).toHaveLength(1);
    expect(loaded.warnings?.[0]?.path).toBe("builtin:codemode");
    expect(loaded.warnings?.[0]?.warning).toContain("registers tool `codemode`");
  });
});

describe("codemode real pi CLI acceptance", () => {
  it("starts with zero extension errors or warnings under recommended settings with codemode.json", () => {
    const cwd = createTempDir();
    const agentDir = createTempDir();
    runPiCliAcceptance({
      cwd,
      agentDir,
      settings: {
        packages: [process.cwd()],
        extensions: ["-builtin:codemode"],
        defaultTools: ["+codemode"],
        codemode: { mode: "only" },
      },
      codemodeConfig: {
        namespaces: {
          fs: {
            description: "File writing and editing",
            display: "collapse",
            tools: ["edit", "write"],
          },
        },
      },
    });
  });

  it("emits the built-in replacement warning when builtin:codemode is not disabled", () => {
    const cwd = createTempDir();
    const agentDir = createTempDir();
    const result = runPiCliAcceptance({
      cwd,
      agentDir,
      settings: {
        packages: [process.cwd()],
        defaultTools: ["+codemode"],
        codemode: { mode: "only" },
      },
      allowExtensionWarnings: true,
    });

    expect(result.extensionWarnings).toHaveLength(1);
    expect(result.extensionWarnings[0]).toContain('Extension package "builtin:codemode"');
    expect(result.extensionWarnings[0]).toContain("registers tool `codemode`");
  });
});
