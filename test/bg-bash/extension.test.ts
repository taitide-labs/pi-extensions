import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxAssistantMessage,
  fauxToolCall,
  getCurrentTools,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { registerFauxProvider } from "@earendil-works/pi-ai/compat";
import {
  createAgentSession,
  createBashToolDefinition,
  DefaultResourceLoader,
  type ExtensionAPI,
  type ExtensionContext,
  type ExtensionFactory,
  type ExtensionToolContext,
  SessionManager,
  SettingsManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, test } from "bun:test";
import { createBgBashExtension } from "@/bg-bash/index.ts";
import { getSessionMap, type RunnerConfig } from "@/bg-bash/runner.ts";
import { createCodemodeWithDataExtension } from "@/codemode/index.ts";
import {
  createBuiltinCodemodeExtension,
  loadPackageExtensions,
  runPiCliAcceptance,
} from "../helpers/extension-loader.ts";

const tempDirs: string[] = [];

function createTempDir(prefix = "pi-bg-bash-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface RecordedMessage {
  readonly message: {
    readonly customType: string;
    readonly content: string;
    readonly display: boolean;
    readonly details?: unknown;
  };
  readonly options?: {
    readonly triggerTurn?: boolean;
    readonly deliverAs?: string;
  };
}

interface Harness {
  readonly tool: ToolDefinition;
  readonly commands: Map<string, (args: string, ctx: ExtensionContext) => Promise<void> | void>;
  readonly handlers: Map<string, (...args: unknown[]) => unknown>;
  readonly sentMessages: RecordedMessage[];
  readonly notifications: Array<{ text: string; level: string }>;
  readonly statuses: Array<{ key: string; value: string | undefined }>;
  readonly ctx: ExtensionToolContext;
  readonly pi: ExtensionAPI;
}

function createHarness(
  sessionId: string,
  cwd: string,
  runnerConfig?: Partial<RunnerConfig>,
): Harness {
  const tools = new Map<string, ToolDefinition>();
  const commands = new Map<string, (args: string, ctx: ExtensionContext) => Promise<void> | void>();
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const sentMessages: RecordedMessage[] = [];
  const notifications: Array<{ text: string; level: string }> = [];
  const statuses: Array<{ key: string; value: string | undefined }> = [];

  const pi = {
    registerTool(tool: ToolDefinition) {
      tools.set(tool.name, tool);
    },
    registerCommand(
      name: string,
      command: { handler: (args: string, ctx: ExtensionContext) => Promise<void> | void },
    ) {
      commands.set(name, command.handler);
    },
    on(event: string, handler: (...args: unknown[]) => unknown) {
      handlers.set(event, handler);
    },
    getSettings: () => ({}),
    sendMessage(message: RecordedMessage["message"], options?: RecordedMessage["options"]) {
      sentMessages.push({ message, options });
    },
  } as unknown as ExtensionAPI;

  const ctx = {
    cwd,
    hasUI: true,
    model: { provider: "google-custom", id: "gemini-4-neon-high" },
    thinkingLevel: "high",
    sessionManager: {
      getSessionId: () => sessionId,
      getSessionFile: () => join(cwd, `${sessionId}.jsonl`),
    },
    ui: {
      notify(text: string, level = "info") {
        notifications.push({ text, level });
      },
      setStatus(key: string, value: string | undefined) {
        statuses.push({ key, value });
      },
    },
  } as unknown as ExtensionToolContext;

  const factory = createBgBashExtension({ runnerConfig });
  factory(pi);

  const tool = tools.get("bash");
  if (!tool) {
    throw new Error("Expected bg-bash to register bash tool");
  }
  return { tool, commands, handlers, sentMessages, notifications, statuses, ctx, pi };
}

function normalizeToolSnapshot(
  tool: Pick<
    ToolDefinition,
    | "name"
    | "label"
    | "description"
    | "promptSnippet"
    | "promptGuidelines"
    | "parameters"
    | "outputSchema"
    | "constrainedSampling"
  >,
) {
  return {
    name: tool.name,
    label: tool.label,
    description: tool.description,
    promptSnippet: tool.promptSnippet,
    promptGuidelines: tool.promptGuidelines,
    parameters: tool.parameters,
    outputSchema: tool.outputSchema,
    constrainedSampling: tool.constrainedSampling,
  };
}

function waitUntil(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  if (predicate()) return Promise.resolve();
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve();
        return;
      }
      if (Date.now() >= deadline) {
        clearInterval(timer);
        reject(new Error(`Condition not met within ${timeoutMs}ms`));
      }
    }, 30);
    timer.unref?.();
  });
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("bg-bash tool definition and skill contract", () => {
  test("upstream builtin bash and wrapped bg-bash tool schemas match snapshots", () => {
    const cwd = createTempDir();
    const builtin = createBashToolDefinition(cwd);
    const harness = createHarness("snap-session", cwd);

    expect(normalizeToolSnapshot(builtin)).toMatchSnapshot("upstream bash tool definition");
    expect(normalizeToolSnapshot(harness.tool)).toMatchSnapshot("wrapped bg-bash tool definition");

    const builtinOutputProps = Object.keys(
      (builtin.outputSchema as { properties: Record<string, unknown> }).properties,
    );
    const wrappedOutputProps = Object.keys(
      (harness.tool.outputSchema as { properties: Record<string, unknown> }).properties,
    );
    for (const key of builtinOutputProps) {
      expect(wrappedOutputProps).toContain(key);
    }
    expect(wrappedOutputProps).toContain("task_id");
    expect(wrappedOutputProps).toContain("log_path");
    expect(wrappedOutputProps).toContain("pid");
  });

  test("bundles subagent skill via resources_discover and hides it when PI_SUBAGENT is set", () => {
    const cwd = createTempDir();
    const prev = process.env.PI_SUBAGENT;
    delete process.env.PI_SUBAGENT;
    try {
      const parent = createHarness("skill-parent", cwd);
      const discover = parent.handlers.get("resources_discover");
      expect(discover).toBeTypeOf("function");
      const discovered = discover?.({ type: "resources_discover", cwd, reason: "startup" }) as {
        skillPaths?: string[];
      };
      expect(discovered.skillPaths).toHaveLength(1);
      const skillsDir = discovered.skillPaths?.[0];
      expect(skillsDir).toBeDefined();
      if (skillsDir) {
        expect(existsSync(join(skillsDir, "subagent", "SKILL.md"))).toBe(true);
        expect(existsSync(join(skillsDir, "subagent", "agents", "openai.yaml"))).toBe(true);
      }

      process.env.PI_SUBAGENT = "1";
      const child = createHarness("skill-child", cwd);
      expect(child.handlers.has("resources_discover")).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.PI_SUBAGENT;
      else process.env.PI_SUBAGENT = prev;
    }
  });
});

describe("bg-bash runtime lifecycle", () => {
  test("passes foreground calls straight through without creating background tasks", async () => {
    const cwd = createTempDir();
    const stateRoot = createTempDir("pi-bg-state-");
    const sessionId = `fg-${Date.now()}`;
    const harness = createHarness(sessionId, cwd, { stateRoot });

    const result = await harness.tool.execute(
      "call-fg-1",
      { command: "echo hello-foreground" },
      undefined,
      undefined,
      harness.ctx,
    );

    const structured = result.structuredContent as { output: string; exit_code: number };
    expect(structured.exit_code).toBe(0);
    expect(structured.output.trim()).toBe("hello-foreground");
    expect(getSessionMap().has(sessionId)).toBe(false);
  });

  test("runs background commands in real shell, preserves exit code on explicit exit, exposes PI_* env, and returns full output", async () => {
    const cwd = createTempDir();
    const stateRoot = createTempDir("pi-bg-state-");
    const sessionId = `bg-shell-${Date.now()}`;
    const harness = createHarness(sessionId, cwd, {
      stateRoot,
      pollIntervalMs: 100,
      exitDebounceMs: 40,
    });

    try {
      const launch = await harness.tool.execute(
        "call-bg-1",
        {
          command:
            'arr=(zero one two); [[ "${arr[1]}" == "one" ]] && echo "env=$PI_SESSION_ID/$PI_PROVIDER/$PI_MODEL" && echo "arr=${arr[2]}" && exit 42',
          background: true,
        },
        undefined,
        undefined,
        harness.ctx,
      );

      const structured = launch.structuredContent as {
        output: string;
        truncated: boolean;
        exit_code?: number;
        task_id: string;
        log_path: string;
        pid: number;
      };
      expect(structured.output).toBe("");
      expect(structured.truncated).toBe(false);
      expect(structured.exit_code).toBeUndefined();
      expect(structured.task_id).toBe("bg-1");
      expect(structured.pid).toBeGreaterThan(1);
      expect(existsSync(structured.log_path)).toBe(true);

      await waitUntil(() => harness.sentMessages.length === 1);

      const wake = harness.sentMessages[0];
      expect(wake?.options).toEqual({ deliverAs: "steer", triggerTurn: true });
      expect(wake?.message.customType).toBe("bg-bash");
      expect(wake?.message.content).toContain("exited (code 42)");
      expect(wake?.message.content).toContain(`env=${sessionId}/google-custom/gemini-4-neon-high`);
      expect(wake?.message.content).toContain("arr=two");
      expect(readFileSync(structured.log_path, "utf8")).toContain("arr=two");
    } finally {
      await (
        harness.handlers.get("session_shutdown") as (
          event: { reason: string },
          ctx: ExtensionContext,
        ) => Promise<void>
      )({ reason: "quit" }, harness.ctx);
    }
  });

  test("merges concurrent completions into a single steer wake message", async () => {
    const cwd = createTempDir();
    const stateRoot = createTempDir("pi-bg-state-");
    const sessionId = `bg-merge-${Date.now()}`;
    const harness = createHarness(sessionId, cwd, {
      stateRoot,
      pollIntervalMs: 150,
      exitDebounceMs: 120,
    });

    try {
      await Promise.all([
        harness.tool.execute(
          "c1",
          { command: "echo first-job", background: true },
          undefined,
          undefined,
          harness.ctx,
        ),
        harness.tool.execute(
          "c2",
          { command: "echo second-job", background: true },
          undefined,
          undefined,
          harness.ctx,
        ),
      ]);

      await waitUntil(() => harness.sentMessages.length === 1);
      const content = harness.sentMessages[0]?.message.content ?? "";
      expect(content).toContain("Background tasks finished (2 total).");
      expect(content).toContain("first-job");
      expect(content).toContain("second-job");
    } finally {
      await (
        harness.handlers.get("session_shutdown") as (
          event: { reason: string },
          ctx: ExtensionContext,
        ) => Promise<void>
      )({ reason: "quit" }, harness.ctx);
    }
  });

  test("enforces timeout and kills the entire process group via /bg kill", async () => {
    const cwd = createTempDir();
    const stateRoot = createTempDir("pi-bg-state-");
    const sessionId = `bg-kill-${Date.now()}`;
    const harness = createHarness(sessionId, cwd, {
      stateRoot,
      pollIntervalMs: 50,
      exitDebounceMs: 20,
      killGraceMs: 200,
    });

    try {
      await harness.tool.execute(
        "c-timeout",
        { command: "sleep 30", timeout: 0.15, background: true },
        undefined,
        undefined,
        harness.ctx,
      );
      await waitUntil(() => harness.sentMessages.length === 1);
      expect(harness.sentMessages[0]?.message.content).toContain("killed (timeout)");

      const childPidFile = join(cwd, "grandchild.pid");
      await harness.tool.execute(
        "c-group",
        { command: `sleep 30 & echo $! > "${childPidFile}"; wait`, background: true },
        undefined,
        undefined,
        harness.ctx,
      );
      await waitUntil(
        () => existsSync(childPidFile) && readFileSync(childPidFile, "utf8").trim().length > 0,
      );
      const grandchildPid = Number(readFileSync(childPidFile, "utf8").trim());
      expect(isPidAlive(grandchildPid)).toBe(true);

      const bgCmd = harness.commands.get("bg");
      expect(bgCmd).toBeTypeOf("function");
      await bgCmd?.("kill bg-2", harness.ctx);

      await waitUntil(() => !isPidAlive(grandchildPid));
      await waitUntil(() => harness.sentMessages.length === 2);
      expect(harness.sentMessages[1]?.message.content).toContain("killed (user)");
    } finally {
      await (
        harness.handlers.get("session_shutdown") as (
          event: { reason: string },
          ctx: ExtensionContext,
        ) => Promise<void>
      )({ reason: "quit" }, harness.ctx);
    }
  });

  test("survives /reload and delivers completion through the reloaded extension instance", async () => {
    const cwd = createTempDir();
    const stateRoot = createTempDir("pi-bg-state-");
    const sessionId = `bg-reload-${Date.now()}`;
    const config: Partial<RunnerConfig> = {
      stateRoot,
      pollIntervalMs: 60,
      exitDebounceMs: 30,
      killGraceMs: 200,
    };

    const first = createHarness(sessionId, cwd, config);
    await first.tool.execute(
      "c-reload",
      { command: "sleep 0.35 && echo survived-reload", background: true },
      undefined,
      undefined,
      first.ctx,
    );

    await (
      first.handlers.get("session_shutdown") as (
        event: { reason: string },
        ctx: ExtensionContext,
      ) => Promise<void>
    )({ reason: "reload" }, first.ctx);

    const reloaded = createHarness(sessionId, cwd, config);
    try {
      (reloaded.handlers.get("session_start") as (event: unknown, ctx: ExtensionContext) => void)(
        { type: "session_start" },
        reloaded.ctx,
      );

      await waitUntil(() => reloaded.sentMessages.length === 1);
      expect(first.sentMessages).toHaveLength(0);
      expect(reloaded.sentMessages[0]?.message.content).toContain("survived-reload");
    } finally {
      await (
        reloaded.handlers.get("session_shutdown") as (
          event: { reason: string },
          ctx: ExtensionContext,
        ) => Promise<void>
      )({ reason: "quit" }, reloaded.ctx);
    }
  });
});

describe("bg-bash package and codemode acceptance", () => {
  test("loads cleanly with all repository extensions and executes background bash inside codemode sandbox", async () => {
    const cwd = createTempDir();
    const agentDir = createTempDir("pi-bg-agent-");
    const stateRoot = createTempDir("pi-bg-e2e-state-");

    const loaded = await loadPackageExtensions({
      cwd,
      agentDir,
      extensionFactories: [createBuiltinCodemodeExtension()],
      additionalExtensionPaths: [
        join(process.cwd(), "extensions/bg-bash/index.ts"),
        join(process.cwd(), "extensions/codemode/index.ts"),
      ],
      settings: {
        extensions: ["-builtin:codemode"],
        defaultTools: ["+codemode"],
        codemode: { mode: "only" },
      },
    });
    expect(loaded.errors).toEqual([]);

    const cliCheck = runPiCliAcceptance({
      cwd,
      agentDir,
      settings: {
        extensions: ["-builtin:codemode"],
        defaultTools: ["+codemode"],
        codemode: { mode: "only" },
      },
    });
    expect(cliCheck.exitCode).toBe(0);

    const settingsManager = SettingsManager.inMemory({
      defaultTools: ["+codemode"],
      codemode: { mode: "only", inlineBudget: 0 },
    });
    const bgFactory: ExtensionFactory = createBgBashExtension({
      runnerConfig: {
        stateRoot,
        pollIntervalMs: 50,
        exitDebounceMs: 25,
        killGraceMs: 200,
      },
    });
    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      extensionFactories: [
        bgFactory,
        createCodemodeWithDataExtension({ configPath: join(agentDir, "codemode.json") }),
      ],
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

    const seenToolNames: string[][] = [];
    const seenUserTexts: string[] = [];
    let callIndex = 0;

    provider.setResponses([
      (context: TranscriptContext) => {
        seenToolNames.push((getCurrentTools(context.messages) ?? []).map((t) => t.name));
        callIndex += 1;
        return fauxAssistantMessage([
          fauxToolCall("codemode", {
            code: `
              const res = await tools.bash({ command: "sleep 0.15 && echo from-codemode-bg", background: true });
              return { task_id: res.task_id, has_log: typeof res.log_path === "string", exit_code: res.exit_code };
            `,
          }),
        ]);
      },
      () => {
        callIndex += 1;
        return fauxAssistantMessage("Started background job; ending turn to await notification.");
      },
      (context: TranscriptContext) => {
        callIndex += 1;
        const last = context.messages.at(-1);
        const content = last && "content" in last ? last.content : "";
        const text =
          typeof content === "string"
            ? content
            : Array.isArray(content)
              ? content
                  .map((part) =>
                    typeof part === "object" && part && "text" in part ? String(part.text) : "",
                  )
                  .join("\n")
              : "";
        seenUserTexts.push(text);
        return fauxAssistantMessage("Received background completion.");
      },
    ]);

    try {
      await session.prompt("Run a background bash job via codemode");
      await waitUntil(() => callIndex >= 3, 5000);
      expect(seenToolNames[0]).toEqual(["codemode"]);
      expect(seenUserTexts.join("\n")).toContain("from-codemode-bg");
      expect(seenUserTexts.join("\n")).toContain("exited (code 0)");
    } finally {
      await session.dispose();
    }
  });
});
