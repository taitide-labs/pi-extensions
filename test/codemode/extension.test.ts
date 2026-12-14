import {
  createCodemodeExtension as createUpstreamCodemodeExtension,
  type ExtensionAPI,
  type ExtensionFactory,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { describe, expect, it, mock } from "bun:test";
import createCodemodeExtension from "@/codemode/index.ts";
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

  it("eliminates conflicting raw-input phrasing and avoids misleading conditional data wording", () => {
    const { tools } = captureExtensionRegistration();
    const tool = getFirstTool(tools);
    const parameters = tool.parameters as {
      properties: Record<string, { description?: string }>;
    };

    expect(tool.description).not.toContain(
      "the input is the raw body of an async function (not JSON",
    );
    expect(tool.description).toContain("const data");
    expect(parameters.properties.code?.description).not.toContain("when `data` is provided");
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
