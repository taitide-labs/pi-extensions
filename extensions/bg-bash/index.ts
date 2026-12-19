import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createBashToolDefinition,
  type ExtensionAPI,
  type ExtensionContext,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { formatLaunchText, formatOutcome, formatTaskList } from "./format.ts";
import {
  DEFAULT_RUNNER_CONFIG,
  ensurePolling,
  getSessionRegistry,
  killBackgroundTask,
  reconcileSession,
  type RunnerConfig,
  type SessionRegistry,
  shutdownSession,
  startBackgroundTask,
  updateFooterStatus,
} from "./runner.ts";

const extensionDir = dirname(fileURLToPath(import.meta.url));
const bundledSkillsDir = join(extensionDir, "skills");

const BACKGROUND_DESCRIPTION =
  "Set background: true to run detached without blocking; returns task_id and log_path immediately and reports exit status and output automatically when done. " +
  "Continue independent work or end your turn to receive the completion; use read(log_path) only when output is truncated or you need to inspect progress.";

const bgBashOutputSchema = Type.Object({
  output: Type.String({ description: "Combined stdout and stderr, possibly truncated" }),
  truncated: Type.Boolean(),
  full_output_path: Type.Optional(Type.String({ description: "Full output, when truncated" })),
  full_output_error: Type.Optional(
    Type.String({
      description: "Why the full output could not be saved, when truncated and saving failed",
    }),
  ),
  exit_code: Type.Optional(Type.Number({ description: "Absent when started in the background" })),
  wall_time_seconds: Type.Number(),
  task_id: Type.Optional(Type.String({ description: "Background task identifier" })),
  log_path: Type.Optional(
    Type.String({ description: "Path to the plain-text background log file" }),
  ),
  pid: Type.Optional(Type.Number({ description: "Background process group leader PID" })),
});

export interface BgBashExtensionOptions {
  readonly runnerConfig?: Partial<RunnerConfig>;
}

function mergeRunnerConfig(override?: Partial<RunnerConfig>): RunnerConfig {
  if (!override) return DEFAULT_RUNNER_CONFIG;
  return {
    stateRoot: override.stateRoot ?? DEFAULT_RUNNER_CONFIG.stateRoot,
    logLimitBytes: override.logLimitBytes ?? DEFAULT_RUNNER_CONFIG.logLimitBytes,
    pollIntervalMs: override.pollIntervalMs ?? DEFAULT_RUNNER_CONFIG.pollIntervalMs,
    exitDebounceMs: override.exitDebounceMs ?? DEFAULT_RUNNER_CONFIG.exitDebounceMs,
    killGraceMs: override.killGraceMs ?? DEFAULT_RUNNER_CONFIG.killGraceMs,
  };
}

function bindRegistry(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  config: RunnerConfig,
): SessionRegistry {
  const registry = getSessionRegistry(ctx.sessionManager.getSessionId());
  registry.pi = pi;
  registry.ctx = ctx;
  ensurePolling(registry, config);
  updateFooterStatus(registry);
  return registry;
}

export function createBgBashExtension(options?: BgBashExtensionOptions): ExtensionFactory {
  const config = mergeRunnerConfig(options?.runnerConfig);

  return (pi: ExtensionAPI) => {
    const builtin = createBashToolDefinition(process.cwd());
    const parameters = Type.Object({
      ...builtin.parameters.properties,
      background: Type.Optional(
        Type.Boolean({
          description:
            "Run detached in the background and return task_id and log_path immediately; completion is reported automatically.",
        }),
      ),
    });

    if (!process.env.PI_SUBAGENT) {
      pi.on("resources_discover", () => ({
        skillPaths: [bundledSkillsDir],
      }));
    }

    pi.registerTool({
      ...builtin,
      description: `${builtin.description} ${BACKGROUND_DESCRIPTION}`,
      parameters,
      outputSchema: bgBashOutputSchema,
      async execute(toolCallId, params, signal, onUpdate, ctx) {
        if (!params.background) {
          const settings = pi.getSettings();
          const delegate = createBashToolDefinition(ctx.cwd, {
            shellPath: settings.shellPath,
            commandPrefix: settings.shellCommandPrefix,
          });
          return delegate.execute(
            toolCallId,
            { command: params.command, timeout: params.timeout },
            signal,
            onUpdate,
            ctx,
          );
        }

        const startedAt = Date.now();
        const registry = bindRegistry(pi, ctx, config);
        const task = await startBackgroundTask(registry, pi, ctx, {
          command: params.command,
          timeout: params.timeout,
          signal,
          config,
        });
        const wallTimeSeconds = Math.round((Date.now() - startedAt) / 100) / 10;

        return {
          content: [{ type: "text", text: formatLaunchText(task) }],
          details: undefined,
          structuredContent: {
            output: "",
            truncated: false,
            wall_time_seconds: wallTimeSeconds,
            task_id: task.id,
            log_path: task.logPath,
            pid: task.pid,
          },
        };
      },
    });

    pi.registerCommand("bg", {
      description: "List background bash tasks or stop one with `/bg kill <id>`",
      handler: async (args, ctx) => {
        const registry = bindRegistry(pi, ctx, config);
        reconcileSession(registry, config);

        const trimmed = args.trim();
        if (trimmed.length === 0 || trimmed === "list") {
          const tasks = [...registry.tasks.values()];
          ctx.ui.notify(formatTaskList(tasks), "info");
          return;
        }

        const parts = trimmed.split(/\s+/);
        if (parts[0] === "kill" && parts.length === 2 && parts[1]) {
          const targetId = parts[1];
          const existing = registry.tasks.get(targetId);
          if (!existing) {
            ctx.ui.notify(`Unknown background task: ${targetId}`, "warning");
            return;
          }
          if (existing.outcome.state !== "running") {
            ctx.ui.notify(
              `Task ${targetId} is already ${formatOutcome(existing.outcome)}.`,
              "info",
            );
            return;
          }
          await killBackgroundTask(registry, targetId, "user", config);
          ctx.ui.notify(`Stopped background task ${targetId}.`, "info");
          return;
        }

        ctx.ui.notify("Usage: /bg [list | kill <id>]", "warning");
      },
    });

    pi.on("session_start", (_event, ctx) => {
      const registry = bindRegistry(pi, ctx, config);
      reconcileSession(registry, config);
    });

    pi.on("session_shutdown", async (event, ctx) => {
      const registry = getSessionRegistry(ctx.sessionManager.getSessionId());
      await shutdownSession(registry, event.reason, config);
    });
  };
}

export default createBgBashExtension();
