import { spawn } from "node:child_process";
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ExtensionAPI,
  type ExtensionContext,
  getShellConfig,
  type ShellConfig,
} from "@earendil-works/pi-coding-agent";
import {
  type BgTaskSummary,
  type CompletedTaskReport,
  formatCompletionMessage,
  type KillReason,
  type TaskOutcome,
} from "./format.ts";

const REGISTRY_KEY = Symbol.for("taitide.pi-bg-bash.sessions.v1");
const MAX_TIMEOUT_MS = 2_147_483_647;
const MAX_TIMEOUT_SECONDS = MAX_TIMEOUT_MS / 1000;
const DEFAULT_LOG_LIMIT_BYTES = 100 * 1024 * 1024;
const MAX_LOG_READ_BYTES = 256 * 1024;
const DEFAULT_POLL_INTERVAL_MS = 2000;
const DEFAULT_EXIT_DEBOUNCE_MS = 100;
const DEFAULT_KILL_GRACE_MS = 3000;

const SESSION_ENV_KEYS: readonly string[] = [
  "PI_SESSION_ID",
  "PI_SESSION_FILE",
  "PI_PROVIDER",
  "PI_MODEL",
  "PI_REASONING_LEVEL",
];

/**
 * Detached wrapper script executed by POSIX `sh`.
 * Runs the user command in a subshell via Pi's configured shell so `exit` inside
 * the command cannot skip writing the exit code file, and silences wrapper-level
 * stderr notices while forwarding the command's stdout/stderr untouched to the log.
 */
const WRAPPER_SCRIPT = [
  "cmd=$1; exit_file=$2; shift 2",
  "exec 3>&2 2>/dev/null",
  '( "$@" "$cmd" 2>&3 3>&- )',
  "code=$?",
  'tmp="${exit_file}.tmp"',
  'printf "%d\\n" "$code" > "$tmp" && mv -f "$tmp" "$exit_file"',
  'exit "$code"',
].join("\n");

interface ProcessGroup {
  readonly pid: number;
  empty: boolean;
  stopping?: Promise<void>;
}

export interface BgTask extends BgTaskSummary {
  readonly sessionId: string;
  readonly cwd: string;
  readonly exitPath: string;
  readonly deadlineAt: number | undefined;
  readonly group: ProcessGroup;
  outcome: TaskOutcome;
  notified: boolean;
}

export interface SessionRegistry {
  readonly sessionId: string;
  readonly tasks: Map<string, BgTask>;
  readonly groups: Map<number, ProcessGroup>;
  nextId: number;
  ending: boolean;
  pi: ExtensionAPI | undefined;
  ctx: ExtensionContext | undefined;
  pollTimer: ReturnType<typeof setInterval> | undefined;
  debounceTimer: ReturnType<typeof setTimeout> | undefined;
  onExitHint: (() => void) | undefined;
}

export interface RunnerConfig {
  readonly stateRoot: string;
  readonly logLimitBytes: number;
  readonly pollIntervalMs: number;
  readonly exitDebounceMs: number;
  readonly killGraceMs: number;
}

export const DEFAULT_RUNNER_CONFIG: RunnerConfig = {
  stateRoot: join(tmpdir(), "pi-bg"),
  logLimitBytes: DEFAULT_LOG_LIMIT_BYTES,
  pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
  exitDebounceMs: DEFAULT_EXIT_DEBOUNCE_MS,
  killGraceMs: DEFAULT_KILL_GRACE_MS,
};

function isSessionMap(value: unknown): value is Map<string, SessionRegistry> {
  return value instanceof Map;
}

export function getSessionMap(): Map<string, SessionRegistry> {
  const existing = Reflect.get(globalThis, REGISTRY_KEY);
  if (isSessionMap(existing)) {
    return existing;
  }
  const created = new Map<string, SessionRegistry>();
  Reflect.set(globalThis, REGISTRY_KEY, created);
  return created;
}

export function getSessionRegistry(sessionId: string): SessionRegistry {
  const all = getSessionMap();
  const existing = all.get(sessionId);
  if (existing) {
    return existing;
  }
  const created: SessionRegistry = {
    sessionId,
    tasks: new Map(),
    groups: new Map(),
    nextId: 1,
    ending: false,
    pi: undefined,
    ctx: undefined,
    pollTimer: undefined,
    debounceTimer: undefined,
    onExitHint: undefined,
  };
  all.set(sessionId, created);
  return created;
}

function getErrnoCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = Reflect.get(error, "code");
  return typeof code === "string" ? code : undefined;
}

function sanitizeSessionDirName(sessionId: string): string {
  const sanitized = sessionId.replace(/[^a-zA-Z0-9._-]/g, "_");
  return sanitized.length > 0 ? sanitized : "default";
}

/** Check whether any process remains in the group; once ESRCH is seen, permanently retire the group to guard against PID reuse. */
function isGroupAlive(group: ProcessGroup): boolean {
  if (group.empty) return false;
  if (!Number.isInteger(group.pid) || group.pid <= 1) {
    group.empty = true;
    return false;
  }
  try {
    process.kill(-group.pid, 0);
    return true;
  } catch (error) {
    if (getErrnoCode(error) === "ESRCH") {
      group.empty = true;
      return false;
    }
    return true;
  }
}

function signalGroup(group: ProcessGroup, signal: "SIGTERM" | "SIGKILL"): boolean {
  if (group.empty || !Number.isInteger(group.pid) || group.pid <= 1) {
    group.empty = true;
    return false;
  }
  try {
    process.kill(-group.pid, signal);
    return true;
  } catch (error) {
    if (getErrnoCode(error) === "ESRCH") {
      group.empty = true;
      return false;
    }
    return false;
  }
}

function waitForGroupGone(group: ProcessGroup, timeoutMs: number): Promise<boolean> {
  if (!isGroupAlive(group)) return Promise.resolve(true);
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      if (!isGroupAlive(group)) {
        clearInterval(timer);
        resolve(true);
        return;
      }
      if (Date.now() >= deadline) {
        clearInterval(timer);
        resolve(!isGroupAlive(group));
      }
    }, 50);
    timer.unref?.();
  });
}

/** Terminate an entire process group cleanly: SIGTERM, wait grace period, then SIGKILL. */
function killProcessGroup(group: ProcessGroup, graceMs = DEFAULT_KILL_GRACE_MS): Promise<void> {
  if (group.empty) return Promise.resolve();
  if (group.stopping) return group.stopping;

  const stopPromise = (async () => {
    if (!signalGroup(group, "SIGTERM")) return;
    if (await waitForGroupGone(group, graceMs)) return;
    if (!signalGroup(group, "SIGKILL")) return;
    await waitForGroupGone(group, Math.min(1000, graceMs));
  })().finally(() => {
    group.stopping = undefined;
  });

  group.stopping = stopPromise;
  return stopPromise;
}

function registerProcessGroup(registry: SessionRegistry, pid: number): ProcessGroup {
  for (const session of getSessionMap().values()) {
    const previous = session.groups.get(pid);
    if (previous) {
      previous.empty = true;
    }
  }
  const group: ProcessGroup = { pid, empty: false };
  registry.groups.set(pid, group);
  return group;
}

/** Validate optional timeout in seconds, aligned with Pi's built-in bash tool. */
function validateTimeoutSeconds(timeout: number | undefined): number | undefined {
  if (timeout === undefined) return undefined;
  if (!Number.isFinite(timeout) || timeout <= 0) {
    throw new Error("Invalid timeout: must be a finite number of seconds");
  }
  if (timeout * 1000 > MAX_TIMEOUT_MS) {
    throw new Error(`Invalid timeout: maximum is ${MAX_TIMEOUT_SECONDS} seconds`);
  }
  return timeout;
}

function buildBackgroundEnv(ctx: ExtensionContext): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of SESSION_ENV_KEYS) {
    delete env[key];
  }
  env.PI_SESSION_ID = ctx.sessionManager.getSessionId();
  const sessionFile = ctx.sessionManager.getSessionFile();
  if (sessionFile) {
    env.PI_SESSION_FILE = sessionFile;
  }
  if (ctx.model) {
    env.PI_PROVIDER = ctx.model.provider;
    env.PI_MODEL = ctx.model.id;
  }
  const thinkingLevel = Reflect.get(ctx, "thinkingLevel");
  if (typeof thinkingLevel === "string" && thinkingLevel.length > 0) {
    env.PI_REASONING_LEVEL = thinkingLevel;
  }
  return env;
}

function resolveShell(shellPath: string | undefined): ShellConfig {
  return getShellConfig(shellPath);
}

function allocateTaskFiles(
  registry: SessionRegistry,
  stateRoot: string,
): { id: string; logPath: string; exitPath: string; logFd: number } {
  const sessionDir = join(stateRoot, sanitizeSessionDirName(registry.sessionId));
  mkdirSync(sessionDir, { recursive: true, mode: 0o700 });

  for (let attempt = 0; attempt < 10_000; attempt++) {
    const id = `bg-${registry.nextId}`;
    registry.nextId += 1;
    const logPath = join(sessionDir, `${id}.log`);
    const exitPath = join(sessionDir, `${id}.exit`);
    if (existsSync(logPath) || existsSync(exitPath)) {
      continue;
    }
    try {
      const logFd = openSync(logPath, "wx", 0o600);
      return { id, logPath, exitPath, logFd };
    } catch (error) {
      if (getErrnoCode(error) === "EEXIST") continue;
      throw error;
    }
  }
  throw new Error("Could not allocate a unique background task id");
}

function readExitCode(exitPath: string): { code: number; endedAt: number } | undefined {
  try {
    const raw = readFileSync(exitPath, "utf8").trim();
    if (!/^-?\d+$/.test(raw)) return undefined;
    const code = Number(raw);
    if (!Number.isSafeInteger(code)) return undefined;
    const endedAt = Math.round(statSync(exitPath).mtimeMs);
    return { code, endedAt };
  } catch {
    return undefined;
  }
}

function safeReadLog(logPath: string): { text: string; partialFileSize?: number } | undefined {
  try {
    const size = statSync(logPath).size;
    if (size <= MAX_LOG_READ_BYTES) {
      return { text: readFileSync(logPath, "utf8") };
    }
    const fd = openSync(logPath, "r");
    try {
      const buffer = Buffer.allocUnsafe(MAX_LOG_READ_BYTES);
      const bytesRead = readSync(fd, buffer, 0, MAX_LOG_READ_BYTES, size - MAX_LOG_READ_BYTES);
      let start = 0;
      while (start < bytesRead && start < 3 && ((buffer[start] ?? 0) & 0xc0) === 0x80) {
        start += 1;
      }
      return { text: buffer.subarray(start, bytesRead).toString("utf8"), partialFileSize: size };
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

function safeFileSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

export function updateFooterStatus(registry: SessionRegistry): void {
  const ctx = registry.ctx;
  if (!ctx?.hasUI) return;
  let runningCount = 0;
  for (const task of registry.tasks.values()) {
    if (task.outcome.state === "running") {
      runningCount += 1;
    }
  }
  ctx.ui.setStatus("bg", runningCount > 0 ? `bg: ${runningCount}` : undefined);
}

function stopTimers(registry: SessionRegistry): void {
  if (registry.pollTimer) {
    clearInterval(registry.pollTimer);
    registry.pollTimer = undefined;
  }
  if (registry.debounceTimer) {
    clearTimeout(registry.debounceTimer);
    registry.debounceTimer = undefined;
  }
}

function hasPendingWork(registry: SessionRegistry): boolean {
  for (const task of registry.tasks.values()) {
    if (task.outcome.state === "running" || !task.notified) {
      return true;
    }
  }
  return false;
}

function scheduleReconcile(
  registry: SessionRegistry,
  config: RunnerConfig = DEFAULT_RUNNER_CONFIG,
): void {
  if (registry.ending) return;
  if (registry.debounceTimer) return;
  const timer = setTimeout(() => {
    registry.debounceTimer = undefined;
    reconcileSession(registry, config);
  }, config.exitDebounceMs);
  timer.unref?.();
  registry.debounceTimer = timer;
}

export function ensurePolling(
  registry: SessionRegistry,
  config: RunnerConfig = DEFAULT_RUNNER_CONFIG,
): void {
  if (registry.ending) return;
  registry.onExitHint = () => scheduleReconcile(registry, config);
  if (!hasPendingWork(registry)) {
    if (registry.pollTimer) {
      clearInterval(registry.pollTimer);
      registry.pollTimer = undefined;
    }
    return;
  }
  if (registry.pollTimer) return;
  const timer = setInterval(() => {
    reconcileSession(registry, config);
  }, config.pollIntervalMs);
  timer.unref?.();
  registry.pollTimer = timer;
}

/** Check running tasks, enforce timeout and log limits, and deliver a merged completion wake message. */
export function reconcileSession(
  registry: SessionRegistry,
  config: RunnerConfig = DEFAULT_RUNNER_CONFIG,
): void {
  if (registry.ending) return;

  const now = Date.now();
  for (const task of registry.tasks.values()) {
    if (task.outcome.state !== "running") continue;

    const exitResult = readExitCode(task.exitPath);
    if (exitResult) {
      isGroupAlive(task.group);
      task.outcome = {
        state: "exited",
        exitCode: exitResult.code,
        endedAt: exitResult.endedAt || now,
      };
      continue;
    }

    if (task.deadlineAt !== undefined && now >= task.deadlineAt) {
      task.outcome = { state: "killed", reason: "timeout", endedAt: now };
      void killProcessGroup(task.group, config.killGraceMs);
      continue;
    }

    if (safeFileSize(task.logPath) > config.logLimitBytes) {
      task.outcome = { state: "killed", reason: "log-limit", endedAt: now };
      void killProcessGroup(task.group, config.killGraceMs);
      continue;
    }

    if (!isGroupAlive(task.group)) {
      const lateExit = readExitCode(task.exitPath);
      task.outcome = lateExit
        ? { state: "exited", exitCode: lateExit.code, endedAt: lateExit.endedAt || now }
        : { state: "exit-unknown", endedAt: now };
    }
  }

  updateFooterStatus(registry);

  const ready: BgTask[] = [];
  for (const task of registry.tasks.values()) {
    if (task.outcome.state !== "running" && !task.notified) {
      ready.push(task);
    }
  }

  if (ready.length > 0 && registry.pi) {
    const reports: CompletedTaskReport[] = ready.map((task) => {
      const log = safeReadLog(task.logPath);
      return {
        task,
        rawLog: log?.text,
        partialFileSize: log?.partialFileSize,
      };
    });
    const content = formatCompletionMessage(reports);
    const details = {
      tasks: ready.map((task) => ({
        id: task.id,
        logPath: task.logPath,
        outcome: task.outcome,
      })),
    };

    for (const task of ready) {
      task.notified = true;
    }
    try {
      registry.pi.sendMessage(
        {
          customType: "bg-bash",
          content,
          display: true,
          details,
        },
        { deliverAs: "steer", triggerTurn: true },
      );
    } catch {
      for (const task of ready) {
        task.notified = false;
      }
    }
  }

  if (!hasPendingWork(registry) && registry.pollTimer) {
    clearInterval(registry.pollTimer);
    registry.pollTimer = undefined;
  }
}

export interface StartTaskOptions {
  readonly command: string;
  readonly timeout?: number;
  readonly signal?: AbortSignal;
  readonly config?: RunnerConfig;
}

/** Launch a detached background command in its own process group and register it on the session. */
export async function startBackgroundTask(
  registry: SessionRegistry,
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  options: StartTaskOptions,
): Promise<BgTask> {
  const config = options.config ?? DEFAULT_RUNNER_CONFIG;
  const timeoutSeconds = validateTimeoutSeconds(options.timeout);
  if (options.signal?.aborted) {
    throw new Error("Command aborted");
  }

  const cwd = ctx.cwd;
  try {
    accessSync(cwd, constants.F_OK);
  } catch {
    throw new Error(`Working directory does not exist: ${cwd}\nCannot execute bash commands.`);
  }

  const settings = pi.getSettings();
  const shellConfig = resolveShell(settings.shellPath);
  const resolvedCommand = settings.shellCommandPrefix
    ? `${settings.shellCommandPrefix}\n${options.command}`
    : options.command;
  const env = buildBackgroundEnv(ctx);

  const { id, logPath, exitPath, logFd } = allocateTaskFiles(registry, config.stateRoot);

  let childPid: number;
  let childRef: ReturnType<typeof spawn>;
  try {
    childRef = spawn(
      "sh",
      [
        "-c",
        WRAPPER_SCRIPT,
        "pi-bg",
        resolvedCommand,
        exitPath,
        shellConfig.shell,
        ...shellConfig.args,
      ],
      {
        cwd,
        env,
        detached: true,
        stdio: ["ignore", logFd, logFd],
      },
    );

    childPid = await new Promise<number>((resolve, reject) => {
      const onError = (err: Error) => {
        childRef.off("spawn", onSpawn);
        reject(err);
      };
      const onSpawn = () => {
        childRef.off("error", onError);
        if (typeof childRef.pid !== "number") {
          reject(new Error("Background process started without a PID"));
          return;
        }
        resolve(childRef.pid);
      };
      childRef.once("error", onError);
      childRef.once("spawn", onSpawn);
    });
  } catch (error) {
    closeSync(logFd);
    rmSync(logPath, { force: true });
    throw error;
  }

  closeSync(logFd);
  childRef.unref();

  const startedAt = Date.now();
  const group = registerProcessGroup(registry, childPid);
  const task: BgTask = {
    id,
    sessionId: registry.sessionId,
    pid: childPid,
    command: options.command,
    cwd,
    logPath,
    exitPath,
    startedAt,
    deadlineAt: timeoutSeconds !== undefined ? startedAt + timeoutSeconds * 1000 : undefined,
    group,
    outcome: { state: "running" },
    notified: false,
  };

  registry.tasks.set(id, task);
  registry.pi = pi;
  registry.ctx = ctx;

  childRef.once("exit", () => {
    registry.onExitHint?.();
  });

  ensurePolling(registry, config);
  updateFooterStatus(registry);
  return task;
}

/** Terminate a running background task by ID and report its killed outcome. */
export async function killBackgroundTask(
  registry: SessionRegistry,
  taskId: string,
  reason: KillReason = "user",
  config: RunnerConfig = DEFAULT_RUNNER_CONFIG,
): Promise<BgTask | undefined> {
  const task = registry.tasks.get(taskId);
  if (!task) return undefined;
  if (task.outcome.state !== "running") return task;

  task.outcome = { state: "killed", reason, endedAt: Date.now() };
  await killProcessGroup(task.group, config.killGraceMs);
  reconcileSession(registry, config);
  return task;
}

/** Clean up all running process groups when a session truly shuts down (non-reload). */
export async function shutdownSession(
  registry: SessionRegistry,
  reason: string,
  config: RunnerConfig = DEFAULT_RUNNER_CONFIG,
): Promise<void> {
  stopTimers(registry);
  registry.onExitHint = undefined;

  if (reason === "reload") {
    return;
  }

  registry.ending = true;
  const kills: Promise<void>[] = [];
  for (const task of registry.tasks.values()) {
    if (task.outcome.state === "running") {
      task.outcome = { state: "killed", reason: "shutdown", endedAt: Date.now() };
      task.notified = true;
    }
    if (!task.group.empty) {
      kills.push(killProcessGroup(task.group, config.killGraceMs));
    }
  }
  await Promise.allSettled(kills);
  if (registry.ctx?.hasUI) {
    registry.ctx.ui.setStatus("bg", undefined);
  }
  getSessionMap().delete(registry.sessionId);
}
