import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  formatSize,
  truncateTail,
} from "@earendil-works/pi-coding-agent";

export type KillReason = "user" | "timeout" | "log-limit" | "shutdown";

export type TaskOutcome =
  | { readonly state: "running" }
  | { readonly state: "exited"; readonly exitCode: number; readonly endedAt: number }
  | { readonly state: "killed"; readonly reason: KillReason; readonly endedAt: number }
  | { readonly state: "exit-unknown"; readonly endedAt: number };

export interface BgTaskSummary {
  readonly id: string;
  readonly pid: number;
  readonly command: string;
  readonly logPath: string;
  readonly startedAt: number;
  readonly outcome: TaskOutcome;
}

export interface TruncationBudget {
  readonly maxLines: number;
  readonly maxBytes: number;
}

const DEFAULT_REPORT_BUDGET: TruncationBudget = {
  maxLines: DEFAULT_MAX_LINES,
  maxBytes: DEFAULT_MAX_BYTES,
};

const ANSI_ESCAPE_PATTERN =
  // Match CSI, OSC (BEL or ST terminated), and single-char ESC sequences.
  // eslint-disable-next-line no-control-regex
  /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)|[@-Z\\-_])/g;

const CONTROL_CHAR_PATTERN =
  // Remove C0/C1 control chars except LF (\n) and TAB (\t), plus DEL.
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;

/** Strip ANSI escape sequences and non-printable control characters while keeping tabs and newlines. */
export function sanitizeLogText(raw: string): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(ANSI_ESCAPE_PATTERN, "")
    .replace(CONTROL_CHAR_PATTERN, "");
}

/** Collapse multiline commands to a single readable preview line. */
function formatCommandPreview(command: string, maxChars = 160): string {
  const oneLine = command.replace(/\s*\n\s*/g, " ⏎ ").trim();
  const chars = Array.from(oneLine);
  if (chars.length <= maxChars) return oneLine;
  return `${chars.slice(0, maxChars).join("")}…`;
}

/** Format elapsed duration as `1.2s` or `2m 5s`. */
export function formatDuration(ms: number): string {
  const clamped = Math.max(0, ms);
  const seconds = clamped / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const totalSeconds = Math.floor(seconds);
  const minutes = Math.floor(totalSeconds / 60);
  const remainingSeconds = totalSeconds % 60;
  return `${minutes}m ${remainingSeconds}s`;
}

/** Render a concise human/model-readable task status label. */
export function formatOutcome(outcome: TaskOutcome): string {
  switch (outcome.state) {
    case "running":
      return "running";
    case "exited":
      return `exited (code ${outcome.exitCode})`;
    case "killed":
      return `killed (${outcome.reason})`;
    case "exit-unknown":
      return "exit unknown";
  }
}

/** Compute task runtime in milliseconds, frozen once settled. */
function taskRuntimeMs(task: BgTaskSummary, now = Date.now()): number {
  const end = task.outcome.state === "running" ? now : task.outcome.endedAt;
  return Math.max(0, end - task.startedAt);
}

/** Build the model-facing text returned immediately when starting a background command. */
export function formatLaunchText(task: BgTaskSummary): string {
  return [
    `Started background task ${task.id}`,
    `PID: ${task.pid}`,
    `Log: ${task.logPath}`,
    "You will be notified automatically with its exit status and output when it finishes.",
    "Continue independent work, or end your turn now if nothing else remains. Do not sleep or poll the log.",
  ].join("\n");
}

/** Format a single task's output using Pi's native truncateTail contract (full output when within limits). */
export function formatTaskOutput(
  rawLog: string | undefined,
  logPath: string,
  budget: TruncationBudget = DEFAULT_REPORT_BUDGET,
  partialFileSize?: number,
): string {
  if (rawLog === undefined) {
    return `(log unavailable: ${logPath})`;
  }
  const cleaned = sanitizeLogText(rawLog).replace(/\n$/, "");
  if (cleaned.length === 0) {
    return "(no output)";
  }

  const result = truncateTail(cleaned, {
    maxLines: budget.maxLines,
    maxBytes: budget.maxBytes,
  });
  if (!result.truncated && partialFileSize === undefined) {
    return result.content;
  }

  if (partialFileSize !== undefined) {
    const footer = `[Showing tail (${formatSize(result.outputBytes)}) of ${formatSize(partialFileSize)} log. Full output: ${logPath} — use read() to inspect]`;
    return `${result.content}\n\n${footer}`;
  }

  const startLine = result.totalLines - result.outputLines + 1;
  const endLine = result.totalLines;
  const limitLabel =
    result.truncatedBy === "bytes" ? ` (${formatSize(result.maxBytes)} limit)` : "";
  const footer = result.lastLinePartial
    ? `[Showing last ${formatSize(result.outputBytes)} of line ${startLine}. Full output: ${logPath} — use read() to inspect]`
    : `[Showing lines ${startLine}-${endLine} of ${result.totalLines}${limitLabel}. Full output: ${logPath} — use read() to inspect]`;
  return `${result.content}\n\n${footer}`;
}

export interface CompletedTaskReport {
  readonly task: BgTaskSummary;
  readonly rawLog: string | undefined;
  readonly partialFileSize?: number;
}

/** Format one or more completed background tasks into a single completion wake message. */
export function formatCompletionMessage(
  reports: readonly CompletedTaskReport[],
  budget: TruncationBudget = DEFAULT_REPORT_BUDGET,
): string {
  if (reports.length === 0) return "";

  const perTaskBudget: TruncationBudget =
    reports.length === 1
      ? budget
      : {
          maxLines: Math.max(20, Math.floor(budget.maxLines / reports.length)),
          maxBytes: Math.max(1024, Math.floor(budget.maxBytes / reports.length)),
        };

  const blocks = reports.map(({ task, rawLog, partialFileSize }) => {
    const header = [
      `Background task ${task.id} finished: ${formatOutcome(task.outcome)}, ran ${formatDuration(taskRuntimeMs(task))}.`,
      `Command: ${formatCommandPreview(task.command)}`,
      `Log: ${task.logPath}`,
    ].join("\n");
    const body = formatTaskOutput(rawLog, task.logPath, perTaskBudget, partialFileSize);
    return `${header}\n\n${body}`;
  });

  if (blocks.length === 1) {
    return blocks[0] ?? "";
  }

  return [
    `Background tasks finished (${reports.length} total).`,
    "",
    blocks.join("\n\n---\n\n"),
  ].join("\n");
}

/** Format the `/bg` task list shown to the user. */
export function formatTaskList(tasks: readonly BgTaskSummary[], now = Date.now()): string {
  if (tasks.length === 0) {
    return "No background tasks in this session.";
  }
  return tasks
    .map(
      (task) =>
        `${task.id} | ${formatOutcome(task.outcome)} | ${formatDuration(taskRuntimeMs(task, now))} | ${formatCommandPreview(task.command, 80)}\n  log: ${task.logPath}`,
    )
    .join("\n");
}
