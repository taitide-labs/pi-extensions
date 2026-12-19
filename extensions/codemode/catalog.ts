import type {
  PendingNamespace,
  ToolExposure,
  ToolNamespace,
} from "@earendil-works/pi-coding-agent";
import {
  type CodemodeCatalogConfig,
  comparePatternSpecificity,
  FALLBACK_NAMESPACE_DESCRIPTION,
  FALLBACK_NAMESPACE_NAME,
  matchesToolPattern,
  type ToolDisplay,
} from "./config.ts";

const CODEMODE_TOOL_NAME = "codemode";
const NAMESPACE_HEADER =
  'Namespaces of tools scripts can call; a namespace is not a tool, api("<tool>") or api("<namespace>") shows signatures:';
const PENDING_NOTE = "connecting: its tools are not listed yet; a call to one by name waits for it";
const NAMESPACE_LINES_CHARS = 4096;

export interface CatalogToolInput {
  readonly name: string;
  readonly exposure: ToolExposure;
  readonly namespace?: ToolNamespace;
}

interface CollapsedToolEntry {
  readonly name: string;
  readonly shortName: string;
}

export interface CollapsedNamespaceGroup {
  readonly name: string;
  readonly description?: string;
  readonly pending: boolean;
  readonly tools: readonly CollapsedToolEntry[];
}

export interface ResolvedCatalog<TTool extends CatalogToolInput> {
  readonly inlineTools: readonly TTool[];
  readonly namespaceGroups: readonly CollapsedNamespaceGroup[];
  readonly customNamespaceTools: Readonly<Record<string, readonly string[]>>;
}

function isEligibleCatalogTool(
  tool: CatalogToolInput,
  activeTools: ReadonlySet<string>,
  mode: "on" | "only",
): boolean {
  if (tool.name === CODEMODE_TOOL_NAME) {
    return false;
  }
  if (tool.exposure === "hidden" || tool.exposure === "model-only") {
    return false;
  }
  if (tool.exposure === "codemode" || tool.exposure === "deferred") {
    return true;
  }
  return mode === "only" && activeTools.has(tool.name);
}

function resolveCustomNamespace(
  toolName: string,
  config: CodemodeCatalogConfig,
): string | undefined {
  const matches: Array<{ nsName: string; pattern: string }> = [];
  for (const [nsName, nsConfig] of Object.entries(config.namespaces)) {
    for (const pattern of nsConfig.tools ?? []) {
      if (matchesToolPattern(pattern, toolName)) {
        matches.push({ nsName, pattern });
      }
    }
  }
  if (matches.length === 0) {
    return undefined;
  }
  matches.sort((left, right) =>
    comparePatternSpecificity(left.pattern, right.pattern, left.nsName, right.nsName),
  );
  return matches[0]?.nsName;
}

function resolveToolDisplay(
  tool: CatalogToolInput,
  assignedNamespace: string | undefined,
  config: CodemodeCatalogConfig,
): ToolDisplay {
  const toolMatches: Array<{ pattern: string; display: ToolDisplay }> = [];
  for (const [pattern, rule] of Object.entries(config.tools)) {
    if (matchesToolPattern(pattern, tool.name)) {
      toolMatches.push({ pattern, display: rule.display });
    }
  }
  if (toolMatches.length > 0) {
    toolMatches.sort((left, right) => comparePatternSpecificity(left.pattern, right.pattern));
    const best = toolMatches[0];
    if (best) {
      return best.display;
    }
  }

  if (assignedNamespace !== undefined) {
    const nsDisplay = config.namespaces[assignedNamespace]?.display;
    if (nsDisplay !== undefined) {
      return nsDisplay;
    }
  }

  if (config.defaultDisplay !== undefined) {
    return config.defaultDisplay;
  }

  return tool.exposure === "codemode" || tool.exposure === "deferred" ? "collapse" : "inline";
}

export function resolveToolDisplayForTool(
  tool: CatalogToolInput,
  config: CodemodeCatalogConfig,
): ToolDisplay {
  const assignedNamespace = tool.namespace?.name ?? resolveCustomNamespace(tool.name, config);
  return resolveToolDisplay(tool, assignedNamespace, config);
}

function formatShortToolName(toolName: string, nativeNamespace: string | undefined): string {
  if (nativeNamespace === undefined) {
    return toolName;
  }
  const exactPrefix = `mcp__${nativeNamespace}__`;
  if (toolName.startsWith(exactPrefix) && toolName.length > exactPrefix.length) {
    return toolName.slice(exactPrefix.length);
  }
  const normalizedPrefix = `mcp__${nativeNamespace.replace(/[^a-zA-Z0-9_]/g, "_")}__`;
  if (toolName.startsWith(normalizedPrefix) && toolName.length > normalizedPrefix.length) {
    return toolName.slice(normalizedPrefix.length);
  }
  return toolName;
}

export function resolveCatalog<TTool extends CatalogToolInput>(
  tools: readonly TTool[],
  pendingNamespaces: readonly PendingNamespace[],
  activeTools: ReadonlySet<string>,
  mode: "on" | "only",
  config: CodemodeCatalogConfig,
): ResolvedCatalog<TTool> {
  const inlineTools: TTool[] = [];
  const collapsedByNs = new Map<string, { description?: string; tools: CollapsedToolEntry[] }>();
  const customNamespaceMap = new Map<string, string[]>();
  const registeredNamespaces = new Set<string>();

  for (const tool of tools) {
    if (!isEligibleCatalogTool(tool, activeTools, mode)) {
      continue;
    }

    const nativeNamespace = tool.namespace?.name;
    if (nativeNamespace !== undefined) {
      registeredNamespaces.add(nativeNamespace);
    }

    const matchedNamespace =
      nativeNamespace !== undefined ? nativeNamespace : resolveCustomNamespace(tool.name, config);

    const display = resolveToolDisplay(tool, matchedNamespace, config);
    if (display === "hide") {
      continue;
    }
    if (display === "direct" && tool.exposure === "direct") {
      continue;
    }
    if (display === "inline") {
      inlineTools.push(tool);
      continue;
    }

    const finalNs = matchedNamespace ?? FALLBACK_NAMESPACE_NAME;
    const configuredDescription = config.namespaces[finalNs]?.description;
    const fallbackDescription =
      nativeNamespace !== undefined
        ? tool.namespace?.description
        : finalNs === FALLBACK_NAMESPACE_NAME
          ? FALLBACK_NAMESPACE_DESCRIPTION
          : undefined;
    const description = configuredDescription ?? fallbackDescription;

    let group = collapsedByNs.get(finalNs);
    if (!group) {
      group = { description, tools: [] };
      collapsedByNs.set(finalNs, group);
    } else if (group.description === undefined && description !== undefined) {
      group.description = description;
    }

    group.tools.push({
      name: tool.name,
      shortName: formatShortToolName(tool.name, nativeNamespace),
    });

    if (nativeNamespace === undefined) {
      let customTools = customNamespaceMap.get(finalNs);
      if (!customTools) {
        customTools = [];
        customNamespaceMap.set(finalNs, customTools);
      }
      customTools.push(tool.name);
    }
  }

  const allGroups: CollapsedNamespaceGroup[] = [];
  for (const [name, group] of collapsedByNs.entries()) {
    allGroups.push({
      name,
      ...(group.description !== undefined ? { description: group.description } : {}),
      pending: false,
      tools: group.tools,
    });
  }

  const seenPending = new Set<string>();
  for (const { namespace } of pendingNamespaces) {
    if (
      registeredNamespaces.has(namespace.name) ||
      collapsedByNs.has(namespace.name) ||
      seenPending.has(namespace.name)
    ) {
      continue;
    }
    const pendingDisplay = config.namespaces[namespace.name]?.display ?? config.defaultDisplay;
    if (pendingDisplay === "hide") {
      continue;
    }
    seenPending.add(namespace.name);
    const description = config.namespaces[namespace.name]?.description ?? namespace.description;
    allGroups.push({
      name: namespace.name,
      ...(description !== undefined ? { description } : {}),
      pending: true,
      tools: [],
    });
  }

  allGroups.sort((left, right) => left.name.localeCompare(right.name));

  const customNamespaceTools: Record<string, readonly string[]> = {};
  for (const [nsName, toolNames] of customNamespaceMap.entries()) {
    customNamespaceTools[nsName] = toolNames;
  }

  return {
    inlineTools,
    namespaceGroups: allGroups,
    customNamespaceTools,
  };
}

export function renderCollapsedNamespacesSection(
  groups: readonly CollapsedNamespaceGroup[],
  maxNamespaceToolNames: number,
): string | undefined {
  if (groups.length === 0) {
    return undefined;
  }

  const heads = groups.map((group) =>
    group.pending ? `${group.name} (${PENDING_NOTE})` : group.name,
  );
  const headChars = heads.reduce((total, head) => total + head.length + 3, 0);
  const perLine = Math.floor((NAMESPACE_LINES_CHARS - headChars) / Math.max(groups.length, 1)) - 2;

  const lines: string[] = [NAMESPACE_HEADER];
  groups.forEach((group, index) => {
    const head = heads[index] ?? group.name;
    const rawDesc = group.description?.trim().replace(/\s+/g, " ") ?? "";
    const summary =
      rawDesc.length <= perLine
        ? rawDesc
        : perLine > 1
          ? `${rawDesc.slice(0, perLine - 1).trimEnd()}…`
          : "";
    lines.push(`- ${head}${summary ? `: ${summary}` : ""}`);

    if (!group.pending && maxNamespaceToolNames > 0 && group.tools.length > 0) {
      if (group.tools.length <= maxNamespaceToolNames) {
        lines.push(`  - ${group.tools.map((tool) => tool.shortName).join(", ")}`);
      } else {
        const visible = group.tools
          .slice(0, maxNamespaceToolNames)
          .map((tool) => tool.shortName)
          .join(", ");
        lines.push(`  - ${visible}, ...`);
      }
    }
  });

  return lines.join("\n");
}

export function composeCodemodeSection(
  inlineSection: string | undefined,
  collapsedSection: string | undefined,
): string | undefined {
  const trimmedInline = inlineSection?.trim();
  const trimmedCollapsed = collapsedSection?.trim();
  if (!trimmedInline && !trimmedCollapsed) {
    return undefined;
  }
  if (!trimmedInline) {
    return trimmedCollapsed;
  }
  if (!trimmedCollapsed) {
    return inlineSection;
  }
  return `${inlineSection?.trimEnd()}\n\n${trimmedCollapsed}`;
}
