import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createCodemodeExtension as createUpstreamCodemodeExtension,
  type ExtensionAPI,
  type ExtensionFactory,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { describe, expect, it, mock } from "bun:test";
import createCodemodeExtension, { createCodemodeWithDataExtension } from "@/codemode/index.ts";
import { formatDataExpanded, formatDataSummary } from "@/codemode/render.ts";

interface CapturedRegistration {
  tools: ToolDefinition[];
  events: string[];
}

function captureExtensionRegistration(
  factory: ExtensionFactory = createCodemodeExtension,
): CapturedRegistration {
  const tools: ToolDefinition[] = [];
  const events: string[] = [];

  const mockPi = {
    registerTool(tool: ToolDefinition) {
      tools.push(tool);
    },
    on(event: string) {
      events.push(event);
    },
    appendEntry: mock(() => {}),
    getPendingNamespaces: () => [],
    getAllTools: () => [],
    getActiveTools: () => [],
    getSettings: () => ({ codemode: { mode: "only", inlineBudget: 0 } }),
  } as unknown as ExtensionAPI;

  factory(mockPi);
  return { tools, events };
}

function normalizeToolSnapshot(tool: ToolDefinition) {
  return {
    name: tool.name,
    promptSnippet: tool.promptSnippet,
    promptGuidelines: tool.promptGuidelines,
    description: tool.description.replace(
      /When a script does not work as described: .+\.$/,
      "When a script does not work as described: <CODEMODE_DOCS_PATH>.",
    ),
    parameters: tool.parameters,
    constrainedSampling: tool.constrainedSampling,
    exposure: tool.exposure,
    defaultActive: tool.defaultActive,
  };
}

function getFirstTool(tools: readonly ToolDefinition[]): ToolDefinition {
  const [tool] = tools;
  expect(tool).toBeDefined();
  if (!tool) {
    throw new Error("Expected at least one registered tool");
  }
  return tool;
}

describe("codemode extension contract", () => {
  it("registers a single codemode tool with data parameter and disabled grammar sampling", () => {
    const { tools, events } = captureExtensionRegistration();

    expect(tools).toHaveLength(1);
    expect(events).toContain("before_agent_start");

    const tool = getFirstTool(tools);
    expect(tool.name).toBe("codemode");
    expect(tool.defaultActive).toBe(false);
    expect(tool.exposure).toBe("model-only");
    expect(tool.constrainedSampling).toBe(false);
    expect(tool.prepareLoadout).toBeTypeOf("function");
    expect(tool.reachesTools).toBeTypeOf("function");

    const parameters = tool.parameters as {
      type: string;
      required: string[];
      properties: Record<string, { type?: string; description?: string }>;
    };
    expect(parameters.type).toBe("object");
    expect(parameters.required).toEqual(["code"]);
    expect(parameters.properties.code?.type).toBe("string");
    expect(parameters.properties.data).toBeDefined();
    expect(parameters.properties.data?.type).toBeUndefined();
  });

  it("fully replaces native description, guidelines, and schema without external docs fallback", () => {
    const { tools } = captureExtensionRegistration();
    const tool = getFirstTool(tools);
    const parameters = tool.parameters as {
      properties: Record<string, { description?: string }>;
    };

    expect(tool.promptSnippet).toBe("Run JavaScript that calls other tools");
    expect(tool.promptGuidelines).toEqual([
      "Use codemode to batch independent tool calls (Promise.allSettled), chain them, or filter large output in a single script instead of multiple round-trips.",
      "Keep code and output compact without comments; separate logic (`code`) from payloads (`data`) to avoid nested JSON/JS/embedded-syntax escaping.",
    ]);
    expect(tool.description).toContain("QuickJS sandbox");
    expect(tool.description).toContain("## Scripts");
    expect(tool.description).toContain("## Globals");
    expect(tool.description).toContain("## Call tools");
    expect(tool.description).toContain("## Find tools");
    expect(tool.description).toContain("## Store values");
    expect(tool.description).not.toContain("When a script does not work as described:");
    expect(tool.description).not.toContain("`models`");
    expect(parameters.properties.code?.description).toBe(
      "Body of an async function (no code fence).",
    );
    expect(parameters.properties.data?.description).toContain("const data");
  });

  it("matches upstream native codemode tool schema and description snapshot", () => {
    const { tools } = captureExtensionRegistration(createUpstreamCodemodeExtension());
    expect(tools).toHaveLength(1);
    expect(normalizeToolSnapshot(getFirstTool(tools))).toMatchSnapshot();
  });

  it("matches wrapped tool schema and normalized description snapshot", () => {
    const { tools } = captureExtensionRegistration();
    expect(tools).toHaveLength(1);
    expect(normalizeToolSnapshot(getFirstTool(tools))).toMatchSnapshot();
  });
  it("notifies once with warning when codemode.json is invalid and falls back safely", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-codemode-invalid-cfg-"));
    try {
      const configPath = join(dir, "codemode.json");
      writeFileSync(configPath, "{ broken json", "utf8");

      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      const mockPi = {
        registerTool() {},
        on(event: string, handler: (...args: unknown[]) => unknown) {
          handlers.set(event, handler);
        },
        appendEntry: mock(() => {}),
        getPendingNamespaces: () => [],
        getAllTools: () => [],
        getActiveTools: () => [],
        getSettings: () => ({ codemode: { mode: "only", inlineBudget: 0 } }),
      } as unknown as ExtensionAPI;

      createCodemodeWithDataExtension({ configPath })(mockPi);

      const notify = mock(() => {});
      const sessionStart = handlers.get("session_start");
      expect(sessionStart).toBeDefined();
      sessionStart?.({}, { ui: { notify } });
      sessionStart?.({}, { ui: { notify } });

      expect(notify).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenCalledWith(expect.stringContaining(configPath), "warning");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("codemode data rendering helpers", () => {
  it("formats concise summaries for objects, arrays, and primitives", () => {
    expect(formatDataSummary({ path: "a.ts", content: "hello" })).toContain("path, content");
    expect(formatDataSummary([1, 2, 3])).toContain("array(3)");
    expect(formatDataSummary("short text")).toContain("string");
    expect(formatDataSummary(null)).toContain("null");
  });

  it("formats expanded JSON output with indentation", () => {
    expect(formatDataExpanded({ a: 1 })).toBe('{\n  "a": 1\n}');
  });
});
