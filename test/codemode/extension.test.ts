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
    expect(tool.description).toContain("Separate logic (`code`) from payloads (`data`)");
    expect(tool.description).toContain("## Globals");
    expect(tool.description).toContain("## Call tools");
    expect(tool.description).toContain("## Find tools");
    expect(tool.description).toContain("## Store values");
    expect(tool.description).not.toContain("When a script does not work as described:");
    expect(tool.description).not.toContain("`models`");
    expect(parameters.properties.code?.description).toBe(
      "Body of an async function (logic only, no code fence; put payloads in `data`).",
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

  it("renders the screenshot case as a raw text block without escapes", () => {
    const html =
      '<!DOCTYPE html>\n<html lang="zh-CN">\n<body>\n\t<svg viewBox="0 0 1200 800"></svg>\n</body>\n</html>';
    expect(formatDataExpanded({ path: "/tmp/pelican.html", html })).toBe(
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

  it("renders nested multiline strings inside list items", () => {
    const data = {
      path: "src/app.ts",
      edits: [
        { oldText: 'const re = /"(\\w+)"/g;\nrun(re);', newText: "run(re, { dry: true });" },
        { oldText: "export {}", newText: "export { run }" },
      ],
    };
    expect(formatDataExpanded(data)).toBe(
      [
        "data:",
        '  path: "src/app.ts"',
        "  edits:",
        "    - oldText: | 2 lines",
        '        const re = /"(\\w+)"/g;',
        "        run(re);",
        '      newText: "run(re, { dry: true });"',
        '    - oldText: "export {}"',
        '      newText: "export { run }"',
      ].join("\n"),
    );
  });

  it("keeps scalars as JSON literals and prints escape-heavy single lines raw", () => {
    const data = {
      regex: '^\\s*"(TODO|FIXME)"',
      limit: 50,
      count: "50",
      dryRun: false,
      owner: null,
      "x-y z": [],
      meta: { authors: {}, matrix: [[1, 2], [3]] },
    };
    expect(formatDataExpanded(data)).toBe(
      [
        "data:",
        "  regex: | 1 line",
        '    ^\\s*"(TODO|FIXME)"',
        "  limit: 50",
        '  count: "50"',
        "  dryRun: false",
        "  owner: null",
        '  "x-y z": []',
        "  meta:",
        "    authors: {}",
        "    matrix:",
        "      - - 1",
        "        - 2",
        "      - - 3",
      ].join("\n"),
    );
  });

  it("renders top-level strings, scalars, and arrays", () => {
    expect(formatDataExpanded('set -e\necho "$f"')).toBe(
      ["data: | 2 lines", "  set -e", '  echo "$f"'].join("\n"),
    );
    expect(formatDataExpanded("plain")).toBe('data: "plain"');
    expect(formatDataExpanded(null)).toBe("data: null");
    expect(formatDataExpanded(["a\nb", 1])).toBe(
      ["data:", "  - | 2 lines", "    a", "    b", "  - 1"].join("\n"),
    );
  });

  it("keeps strings with terminal control characters escaped", () => {
    expect(formatDataExpanded({ log: '\u001b[31m"red"\n' })).toBe(
      'data:\n  log: "\\u001b[31m\\"red\\"\\n"',
    );
  });

  it("never truncates large payloads, like the expanded code view", () => {
    const html = Array.from({ length: 5000 }, (_, i) => `<p data-i="${i}">row</p>`).join("\n");
    const lines = formatDataExpanded({ html }).split("\n");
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
        const [header, ...body] = formatDataExpanded({ text }).split("\n").slice(1);
        expect(header).toBe(`  text: | ${text.split("\n").length} lines`);
        expect(body.map((line) => line.slice(4))).toEqual(text.split("\n"));
      }),
    );
  });

  it("never emits control characters other than newlines", () => {
    fc.assert(
      fc.property(fc.jsonValue(), fc.string({ unit: "binary" }), (json, text) => {
        const output = formatDataExpanded({ json, text });
        // oxlint-disable-next-line no-control-regex -- asserts that no control characters reach the terminal.
        expect(output).not.toMatch(/[\u0000-\u0009\u000B-\u001F]/);
      }),
    );
  });
});
