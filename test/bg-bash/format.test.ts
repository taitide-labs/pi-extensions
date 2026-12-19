import * as fc from "fast-check";
import { describe, expect, test } from "bun:test";
import {
  type BgTaskSummary,
  formatCompletionMessage,
  formatDuration,
  formatLaunchText,
  formatTaskList,
  formatTaskOutput,
  sanitizeLogText,
} from "@/bg-bash/format.ts";

describe("bg-bash format helpers", () => {
  test("sanitizeLogText removes ANSI sequences and control chars while keeping tabs and newlines", () => {
    const raw = "\u001B[31mError:\u001B[0m\tfailed\r\n\u001B]0;title\u0007line\u00082\n";
    expect(sanitizeLogText(raw)).toBe("Error:\tfailed\nline2\n");

    fc.assert(
      fc.property(fc.string(), (input) => {
        const cleaned = sanitizeLogText(input);
        expect(sanitizeLogText(cleaned)).toBe(cleaned);
        expect(cleaned).not.toContain("\r");
        expect(cleaned).not.toContain("\u001B");
      }),
    );
  });

  test("formatTaskOutput returns full output under budget and truncates tail over budget", () => {
    const shortOutput = "alpha\nbeta\ngamma\n";
    expect(formatTaskOutput(shortOutput, "/tmp/pi-bg/s/bg-1.log")).toBe("alpha\nbeta\ngamma");

    const longOutput = Array.from({ length: 40 }, (_, i) => `line-${i + 1}`).join("\n");
    const truncated = formatTaskOutput(longOutput, "/tmp/pi-bg/s/bg-1.log", {
      maxLines: 5,
      maxBytes: 1024,
    });
    expect(truncated).toContain("line-36\nline-37\nline-38\nline-39\nline-40");
    expect(truncated).toContain("Showing lines 36-40 of 40");
    expect(truncated).toContain("/tmp/pi-bg/s/bg-1.log");
    expect(truncated).toContain("use read() to inspect");
  });

  test("formatDuration formats sub-minute and multi-minute durations", () => {
    expect(formatDuration(0)).toBe("0.0s");
    expect(formatDuration(1250)).toBe("1.3s");
    expect(formatDuration(125_000)).toBe("2m 5s");
  });

  test("formatted launch, completion, and list messages match snapshots", () => {
    const runningTask: BgTaskSummary = {
      id: "bg-1",
      pid: 4242,
      command: "bun test",
      logPath: "/tmp/pi-bg/session-1/bg-1.log",
      startedAt: 1000,
      outcome: { state: "running" },
    };
    expect(formatLaunchText(runningTask)).toMatchSnapshot("launch text");

    const exitedTask: BgTaskSummary = {
      ...runningTask,
      outcome: { state: "exited", exitCode: 0, endedAt: 3400 },
    };
    expect(
      formatCompletionMessage([{ task: exitedTask, rawLog: "all 12 tests passed\n" }]),
    ).toMatchSnapshot("single full completion");

    const longLog = Array.from({ length: 12 }, (_, i) => `build output line ${i + 1}`).join("\n");
    expect(
      formatCompletionMessage([{ task: exitedTask, rawLog: longLog }], {
        maxLines: 4,
        maxBytes: 4096,
      }),
    ).toMatchSnapshot("single truncated completion");

    const killedTask: BgTaskSummary = {
      id: "bg-2",
      pid: 4243,
      command: "sleep 60\necho done",
      logPath: "/tmp/pi-bg/session-1/bg-2.log",
      startedAt: 1000,
      outcome: { state: "killed", reason: "timeout", endedAt: 61_000 },
    };
    expect(
      formatCompletionMessage([
        { task: exitedTask, rawLog: "ok\n" },
        { task: killedTask, rawLog: "partial line\n" },
      ]),
    ).toMatchSnapshot("merged multi-task completion");

    expect(formatTaskList([runningTask, killedTask], 4500)).toMatchSnapshot("bg task list");
  });
});
