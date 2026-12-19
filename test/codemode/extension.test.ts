import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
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
  it("registers a single codemode tool with typed data entries before code and disabled grammar sampling", () => {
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
    expect(Object.keys(parameters.properties)).toEqual(["data", "code"]);
    expect(parameters.properties.data?.type).toBe("array");
    expect(parameters.properties.code?.type).toBe("string");
  });

  it("fully replaces native description and schema while preserving upstream snippet and guidelines", () => {
    const { tools: upstreamTools } = captureExtensionRegistration(
      createUpstreamCodemodeExtension(),
    );
    const upstreamTool = getFirstTool(upstreamTools);
    const { tools } = captureExtensionRegistration();
    const tool = getFirstTool(tools);
    const parameters = tool.parameters as {
      properties: Record<string, { description?: string }>;
    };

    expect(tool.promptSnippet).toBe(upstreamTool.promptSnippet);
    expect(tool.promptGuidelines).toEqual(upstreamTool.promptGuidelines);
    expect(tool.description).toContain("QuickJS sandbox");
    expect(tool.description).toContain("## Scripts");
    expect(tool.description).toContain("Separate logic (`code`) from string payloads (`data`)");
    expect(tool.description).toContain("declare const data: Record<string, string>;");
    expect(tool.description).toContain("## Globals");
    expect(tool.description).toContain("## Call tools");
    expect(tool.description).toContain("## Find tools");
    expect(tool.description).toContain("## Store values");
    expect(tool.description).not.toContain("When a script does not work as described:");
    expect(tool.description).not.toContain("`models`");
    expect(parameters.properties.code?.description).toBe(
      "Body of an async function (logic only, no code fence; put string payloads in `data`).",
    );
    expect(parameters.properties.data?.description).toContain("const data: Record<string, string>");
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

  it("removes direct tools from hiddenDeclarations and annotates structured outputs even when mode option is fixed to only", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-codemode-direct-loadout-"));
    try {
      const configPath = join(dir, "codemode.json");
      writeFileSync(
        configPath,
        JSON.stringify({
          tools: {
            bash: { display: "direct" },
            edit: { display: "hide" },
          },
        }),
        "utf8",
      );

      const { tools } = captureExtensionRegistration(
        createCodemodeWithDataExtension({ configPath, mode: "only" }),
      );
      const codemodeTool = getFirstTool(tools);

      const bashTool = {
        name: "bash",
        label: "bash",
        description: "Run a shell command.",
        parameters: { type: "object", properties: {} },
        outputSchema: {
          type: "object",
          properties: { exit_code: { type: "number" } },
          required: ["exit_code"],
        },
        execute: async () => ({ content: [] }),
      };
      const readTool = {
        name: "read",
        label: "read",
        description: "Read a file.",
        parameters: { type: "object", properties: {} },
        execute: async () => ({ content: [] }),
      };
      const editTool = {
        name: "edit",
        label: "edit",
        description: "Edit a file.",
        parameters: { type: "object", properties: {} },
        execute: async () => ({ content: [] }),
      };

      const changes = codemodeTool.prepareLoadout?.({
        declared: [bashTool, readTool, editTool] as never,
        callable: [bashTool, readTool, editTool] as never,
        registered: [bashTool, readTool, editTool] as never,
        getExposure: () => "direct",
        getNamespace: () => undefined,
        getPromptGuidelines: () => [],
      });

      expect(changes?.hiddenDeclarations).toEqual(["read", "edit"]);
      expect(changes?.descriptions?.bash).toContain("Run a shell command.");
      expect(changes?.descriptions?.bash).toContain("Codemode: `tools.bash(args)` resolves to");
      expect(changes?.descriptions?.read).toBeUndefined();
      expect(changes?.descriptions?.edit).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("codemode data rendering helpers", () => {
  it("formats concise summaries for named string entries", () => {
    expect(formatDataSummary([])).toBe("data: {} (0B)");
    expect(
      formatDataSummary([
        { name: "path", value: "a.ts" },
        { name: "content", value: "hello" },
      ]),
    ).toBe("data: { path, content } (9B)");
    expect(
      formatDataSummary([
        { name: "a", value: "1" },
        { name: "b", value: "2" },
        { name: "c", value: "3" },
        { name: "d", value: "4" },
        { name: "e", value: "5" },
      ]),
    ).toBe("data: { a, b, c, d, +1 } (5B)");
  });

  it("renders multiline strings as raw text blocks without escapes", () => {
    const html =
      '<!DOCTYPE html>\n<html lang="zh-CN">\n<body>\n\t<svg viewBox="0 0 1200 800"></svg>\n</body>\n</html>';
    expect(
      formatDataExpanded([
        { name: "path", value: "/tmp/pelican.html" },
        { name: "html", value: html },
      ]),
    ).toBe(
      [
        "data:",
        '  path: "/tmp/pelican.html"',
        "  html: | 6 lines",
        "    <!DOCTYPE html>",
        '    <html lang="zh-CN">',
        "    <body>",
        '       <svg viewBox="0 0 1200 800"></svg>',
        "    </body>",
        "    </html>",
      ].join("\n"),
    );
  });

  it("prints escape-heavy single lines raw and quotes non-identifier entry names", () => {
    expect(
      formatDataExpanded([
        { name: "regex", value: '^\\s*"(TODO|FIXME)"' },
        { name: "src/a-b.ts", value: "export const ok = true;" },
        { name: "x-y z", value: "plain" },
      ]),
    ).toBe(
      [
        "data:",
        "  regex: | 1 line",
        '    ^\\s*"(TODO|FIXME)"',
        '  "src/a-b.ts": "export const ok = true;"',
        '  "x-y z": "plain"',
      ].join("\n"),
    );
  });

  it("renders empty entry list cleanly", () => {
    expect(formatDataExpanded([])).toBe("data: {}");
  });

  it("keeps strings with terminal control characters escaped", () => {
    expect(formatDataExpanded([{ name: "log", value: '\u001b[31m"red"\n' }])).toBe(
      'data:\n  log: "\\u001b[31m\\"red\\"\\n"',
    );
  });

  it("never truncates large payloads, like the expanded code view", () => {
    const html = Array.from({ length: 5000 }, (_, i) => `<p data-i="${i}">row</p>`).join("\n");
    const lines = formatDataExpanded([{ name: "html", value: html }]).split("\n");
    expect(lines).toHaveLength(5002);
    expect(lines.at(-1)).toBe('    <p data-i="4999">row</p>');
  });

  it("preserves every line of raw text blocks", () => {
    const rawText = fc
      .array(fc.string({ unit: fc.constantFrom("a", " ", '"', "\\", "$", "{", "中") }), {
        minLength: 2,
        maxLength: 8,
      })
      .map((lines) => lines.join("\n"));
    fc.assert(
      fc.property(rawText, (text) => {
        const [header, ...body] = formatDataExpanded([{ name: "text", value: text }])
          .split("\n")
          .slice(1);
        expect(header).toBe(`  text: | ${text.split("\n").length} lines`);
        expect(body.map((line) => line.slice(4))).toEqual(text.split("\n"));
      }),
    );
  });

  it("never emits control characters other than newlines", () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1 }), fc.string({ unit: "binary" }), (name, value) => {
        const output = formatDataExpanded([{ name, value }]);
        // oxlint-disable-next-line no-control-regex -- asserts that no control characters reach the terminal.
        expect(output).not.toMatch(/[\u0000-\u0009\u000B-\u001F]/);
      }),
    );
  });
});
