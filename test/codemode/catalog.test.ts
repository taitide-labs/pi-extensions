import type { PendingNamespace, ToolExposure } from "@earendil-works/pi-coding-agent";
import * as fc from "fast-check";
import { describe, expect, it } from "bun:test";
import {
  type CatalogToolInput,
  composeCodemodeSection,
  renderCollapsedNamespacesSection,
  resolveCatalog,
} from "@/codemode/catalog.ts";
import {
  type CodemodeCatalogConfig,
  DEFAULT_CATALOG_CONFIG,
  FALLBACK_NAMESPACE_NAME,
} from "@/codemode/config.ts";

function makeTool(
  name: string,
  exposure: ToolExposure = "direct",
  ns?: { name: string; description?: string },
): CatalogToolInput {
  return {
    name,
    exposure,
    ...(ns ? { namespace: ns } : {}),
  };
}

function makePending(name: string, description?: string): PendingNamespace {
  return {
    namespace: { name, ...(description ? { description } : {}) },
    ready: Promise.resolve(),
  };
}

describe("codemode catalog classification & rendering", () => {
  it("matches snapshot: default config keeps direct tools inline and lists MCP tool names", () => {
    const tools = [
      makeTool("read"),
      makeTool("bash"),
      makeTool("mcp__git__status", "codemode", {
        name: "git",
        description: "Local git operations",
      }),
      makeTool("mcp__git__diff", "codemode", { name: "git", description: "Local git operations" }),
    ];
    const resolved = resolveCatalog(
      tools,
      [],
      new Set(["read", "bash"]),
      "only",
      DEFAULT_CATALOG_CONFIG,
    );
    expect(resolved.inlineTools.map((t) => t.name)).toEqual(["read", "bash"]);
    expect(resolved.customNamespaceTools).toEqual({});
    const section = renderCollapsedNamespacesSection(
      resolved.namespaceGroups,
      DEFAULT_CATALOG_CONFIG.maxNamespaceToolNames,
    );
    expect(section).toMatchSnapshot();
  });

  it("matches snapshot: custom collapsed namespace, small & truncated MCP, and pending namespace", () => {
    const tools = [
      makeTool("read"),
      makeTool("edit"),
      makeTool("write"),
      makeTool("grep"),
      makeTool("mcp__git__status", "codemode", {
        name: "git",
        description: "Local git operations",
      }),
      makeTool("mcp__git__diff", "codemode", { name: "git", description: "Local git operations" }),
      makeTool("mcp__git__log", "codemode", { name: "git", description: "Local git operations" }),
      makeTool("mcp__github__list_issues", "codemode", {
        name: "github",
        description: "GitHub API server",
      }),
      makeTool("mcp__github__create_issue", "codemode", {
        name: "github",
        description: "GitHub API server",
      }),
      makeTool("mcp__github__get_pr", "codemode", {
        name: "github",
        description: "GitHub API server",
      }),
      makeTool("mcp__github__merge_pr", "codemode", {
        name: "github",
        description: "GitHub API server",
      }),
    ];

    const config: CodemodeCatalogConfig = {
      maxNamespaceToolNames: 2,
      namespaces: {
        fs: { description: "File editing tools", display: "collapse", tools: ["edit", "write"] },
        empty_ns: { description: "Should never render" },
      },
      tools: {
        grep: { display: "collapse" },
        mcp__git__status: { display: "inline" },
      },
    };

    const resolved = resolveCatalog(
      tools,
      [makePending("linear", "Linear issue tracker")],
      new Set(["read", "edit", "write", "grep"]),
      "only",
      config,
    );

    expect(resolved.inlineTools.map((t) => t.name)).toEqual(["read", "mcp__git__status"]);
    expect(resolved.customNamespaceTools).toEqual({
      fs: ["edit", "write"],
      [FALLBACK_NAMESPACE_NAME]: ["grep"],
    });

    const section = renderCollapsedNamespacesSection(
      resolved.namespaceGroups,
      config.maxNamespaceToolNames,
    );
    expect(section).toMatchSnapshot();
  });

  it("omits namespace completely when all of its tools are inlined", () => {
    const tools = [
      makeTool("mcp__git__status", "codemode", { name: "git", description: "Git" }),
      makeTool("mcp__git__diff", "codemode", { name: "git", description: "Git" }),
    ];
    const config: CodemodeCatalogConfig = {
      maxNamespaceToolNames: 20,
      namespaces: { git: { display: "inline" } },
      tools: {},
    };
    const resolved = resolveCatalog(tools, [], new Set(), "only", config);
    expect(resolved.inlineTools.map((t) => t.name)).toEqual(["mcp__git__status", "mcp__git__diff"]);
    expect(resolved.namespaceGroups).toEqual([]);
    expect(renderCollapsedNamespacesSection(resolved.namespaceGroups, 20)).toBeUndefined();
  });

  it("omits tool name lines when maxNamespaceToolNames is 0 (native parity)", () => {
    const tools = [
      makeTool("mcp__git__status", "codemode", {
        name: "git",
        description: "Local git operations",
      }),
    ];
    const config: CodemodeCatalogConfig = {
      maxNamespaceToolNames: 0,
      namespaces: {},
      tools: {},
    };
    const resolved = resolveCatalog(tools, [], new Set(), "only", config);
    expect(renderCollapsedNamespacesSection(resolved.namespaceGroups, 0)).toMatchSnapshot();
  });

  it("omits tools and pending namespaces configured as hide from the codemode catalog", () => {
    const tools = [
      makeTool("read"),
      makeTool("bg_wait"),
      makeTool("subagent_launch"),
      makeTool("mcp__noise__ping", "codemode", { name: "noise", description: "Noisy server" }),
    ];
    const config: CodemodeCatalogConfig = {
      maxNamespaceToolNames: 20,
      namespaces: {
        hidden_custom: { display: "hide", tools: ["subagent_*"] },
        noise: { display: "hide" },
        pending_hidden: { display: "hide" },
      },
      tools: {
        bg_wait: { display: "hide" },
      },
    };

    const resolved = resolveCatalog(
      tools,
      [
        makePending("pending_hidden", "Hidden pending"),
        makePending("pending_visible", "Visible pending"),
      ],
      new Set(["read", "bg_wait", "subagent_launch"]),
      "only",
      config,
    );

    expect(resolved.inlineTools.map((t) => t.name)).toEqual(["read"]);
    expect(resolved.namespaceGroups.map((g) => g.name)).toEqual(["pending_visible"]);
    expect(resolved.customNamespaceTools).toEqual({});
  });

  it("omits pending namespaces when defaultDisplay is hide unless explicitly overridden", () => {
    const config: CodemodeCatalogConfig = {
      defaultDisplay: "hide",
      maxNamespaceToolNames: 20,
      namespaces: {
        allowed: { display: "collapse" },
      },
      tools: {},
    };

    const resolved = resolveCatalog(
      [],
      [makePending("allowed", "Allowed"), makePending("blocked", "Blocked")],
      new Set(),
      "only",
      config,
    );

    expect(resolved.namespaceGroups.map((g) => g.name)).toEqual(["allowed"]);
  });

  it("omits active direct tools configured as direct and falls back to collapse for inactive codemode/deferred tools", () => {
    const tools = [
      makeTool("read"),
      makeTool("bash"),
      makeTool("mcp__direct_srv__ping", "direct", {
        name: "direct_srv",
        description: "Direct MCP",
      }),
      makeTool("mcp__cm_srv__query", "deferred", {
        name: "cm_srv",
        description: "Codemode MCP",
      }),
    ];
    const config: CodemodeCatalogConfig = {
      maxNamespaceToolNames: 20,
      namespaces: {
        shell: { display: "direct", tools: ["bash"] },
      },
      tools: {
        mcp__direct_srv__ping: { display: "direct" },
        mcp__cm_srv__query: { display: "direct" },
      },
    };

    const resolved = resolveCatalog(
      tools,
      [],
      new Set(["read", "bash", "mcp__direct_srv__ping"]),
      "only",
      config,
    );

    expect(resolved.inlineTools.map((t) => t.name)).toEqual(["read"]);
    expect(resolved.namespaceGroups.map((g) => g.name)).toEqual(["cm_srv"]);
    expect(resolved.namespaceGroups[0]?.tools.map((t) => t.name)).toEqual(["mcp__cm_srv__query"]);
    expect(resolved.customNamespaceTools).toEqual({});
  });

  it("never moves MCP tools out of their native namespace even if a custom namespace glob matches", () => {
    const tools = [
      makeTool("mcp__github__list_issues", "codemode", { name: "github", description: "GitHub" }),
    ];
    const config: CodemodeCatalogConfig = {
      maxNamespaceToolNames: 20,
      namespaces: {
        custom: { description: "Custom", display: "collapse", tools: ["mcp__*"] },
      },
      tools: {},
    };
    const resolved = resolveCatalog(tools, [], new Set(), "only", config);
    expect(resolved.namespaceGroups.map((g) => g.name)).toEqual(["github"]);
    expect(resolved.customNamespaceTools).toEqual({});
  });

  it("enforces partition, truncation, and idempotency invariants across arbitrary catalogs", () => {
    const toolArb = fc.record({
      id: fc.integer({ min: 1, max: 300 }),
      isMcp: fc.boolean(),
      nsIndex: fc.integer({ min: 1, max: 5 }),
    });

    fc.assert(
      fc.property(
        fc.uniqueArray(toolArb, {
          selector: (t) => `${t.isMcp ? "m" : "d"}_${t.id}`,
          maxLength: 80,
        }),
        fc.integer({ min: 0, max: 25 }),
        fc.constantFrom<"inline" | "collapse" | "hide" | "direct" | undefined>(
          undefined,
          "inline",
          "collapse",
          "hide",
          "direct",
        ),
        (specs, maxNames, defaultDisplay) => {
          const tools: CatalogToolInput[] = specs.map((spec) =>
            spec.isMcp
              ? makeTool(`mcp__srv${spec.nsIndex}__op_${spec.id}`, "codemode", {
                  name: `srv${spec.nsIndex}`,
                  description: `Server ${spec.nsIndex}`,
                })
              : makeTool(`tool_${spec.id}`, "direct"),
          );
          const active = new Set(tools.filter((t) => t.exposure === "direct").map((t) => t.name));
          const config: CodemodeCatalogConfig = {
            ...(defaultDisplay !== undefined ? { defaultDisplay } : {}),
            maxNamespaceToolNames: maxNames,
            namespaces: {
              grp: { description: "Grouped", display: "collapse", tools: ["tool_1*"] },
            },
            tools: {
              tool_2: { display: "inline" },
              tool_3: { display: "hide" },
              tool_4: { display: "direct" },
              "mcp__srv1__op_1*": { display: "inline" },
              "mcp__srv2__op_2*": { display: "hide" },
            },
          };

          const first = resolveCatalog(tools, [], active, "only", config);
          const second = resolveCatalog(tools, [], active, "only", config);

          const renderedFirst = renderCollapsedNamespacesSection(first.namespaceGroups, maxNames);
          const renderedSecond = renderCollapsedNamespacesSection(second.namespaceGroups, maxNames);
          expect(renderedFirst).toBe(renderedSecond);

          const inlineNames = first.inlineTools.map((t) => t.name);
          const collapsedNames = first.namespaceGroups.flatMap((g) => g.tools.map((t) => t.name));
          const combined = [...inlineNames, ...collapsedNames];

          expect(new Set(combined).size).toBe(combined.length);
          for (const name of combined) {
            expect(tools.some((t) => t.name === name)).toBe(true);
          }
          expect(combined).not.toContain("tool_3");
          expect(combined).not.toContain("tool_4");

          if (renderedFirst && maxNames > 0) {
            const toolLines = renderedFirst.split("\n").filter((line) => line.startsWith("  - "));
            for (const line of toolLines) {
              const parts = line.slice(4).split(", ");
              const hasEllipsis = parts.at(-1) === "...";
              const nameCount = hasEllipsis ? parts.length - 1 : parts.length;
              expect(nameCount).toBeLessThanOrEqual(maxNames);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it("composes upper inline and lower collapsed sections cleanly", () => {
    expect(composeCodemodeSection(undefined, undefined)).toBeUndefined();
    expect(composeCodemodeSection("### `read`\n", undefined)).toBe("### `read`\n");
    expect(composeCodemodeSection(undefined, "Namespaces...")).toBe("Namespaces...");
    expect(composeCodemodeSection("### `read`\n\n", "Namespaces...")).toBe(
      "### `read`\n\nNamespaces...",
    );
  });
});
