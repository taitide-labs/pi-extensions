import {
  type BeforeAgentStartEvent,
  type CodemodeExtensionOptions,
  createCodemodeExtension,
  type ExtensionAPI,
  type ExtensionContext,
  type ExtensionFactory,
  type PendingNamespace,
  type ToolDefinition,
  type ToolInfo,
} from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import {
  composeCodemodeSection,
  renderCollapsedNamespacesSection,
  resolveCatalog,
} from "./catalog.ts";
import { type ConfigLoadResult, loadCodemodeCatalogConfig } from "./config.ts";
import { injectDataIntoScript } from "./inject.ts";
import {
  CODEMODE_DATA_PARAMETERS,
  CODEMODE_DESCRIPTION,
  CODEMODE_PROMPT_GUIDELINES,
  CODEMODE_PROMPT_SNIPPET,
  type CodemodeDataInput,
  type NativeCodemodeSchema,
} from "./prompt.ts";
import { wrapCodemodeRenderCall } from "./render.ts";

const CODEMODE_TOOL_NAME = "codemode";

export interface CodemodeWithDataOptions extends CodemodeExtensionOptions {
  readonly configPath?: string;
}

type BeforeAgentStartHandler = (event: BeforeAgentStartEvent, ctx: ExtensionContext) => unknown;

interface ScopedNativeApiOverride {
  readonly tools: ToolInfo[];
  readonly activeTools: string[];
  readonly pendingNamespaces: PendingNamespace[];
}

function isNativeCodemodeTool<TDetails, TState>(
  tool: ToolDefinition<TSchema, TDetails, TState>,
): tool is ToolDefinition<NativeCodemodeSchema, TDetails, TState> {
  return tool.name === CODEMODE_TOOL_NAME;
}

function wrapCodemodeToolDefinition<TDetails, TState>(
  tool: ToolDefinition<NativeCodemodeSchema, TDetails, TState>,
  getCustomNamespaceTools: () => Readonly<Record<string, readonly string[]>>,
): ToolDefinition<typeof CODEMODE_DATA_PARAMETERS, TDetails, TState> {
  const { prepareArguments: _ignoredPrepareArguments, ...rest } = tool;
  return {
    ...rest,
    description: CODEMODE_DESCRIPTION,
    promptSnippet: CODEMODE_PROMPT_SNIPPET,
    promptGuidelines: [...CODEMODE_PROMPT_GUIDELINES],
    parameters: CODEMODE_DATA_PARAMETERS,
    constrainedSampling: false,
    execute(toolCallId, params: CodemodeDataInput, signal, onUpdate, ctx) {
      const injectedCode = injectDataIntoScript(
        params.code,
        params.data,
        getCustomNamespaceTools(),
      );
      return tool.execute(toolCallId, { code: injectedCode }, signal, onUpdate, ctx);
    },
    renderCall: wrapCodemodeRenderCall(tool.renderCall),
  };
}

function createInterceptingApi(
  pi: ExtensionAPI,
  configLoadResult: ConfigLoadResult,
  options?: CodemodeWithDataOptions,
): ExtensionAPI {
  let latestCustomNamespaceTools: Readonly<Record<string, readonly string[]>> = {};
  let scopedOverride: ScopedNativeApiOverride | undefined;
  let warnedInvalidConfig = false;

  const notifyInvalidConfigOnce = (ctx: ExtensionContext) => {
    if (warnedInvalidConfig || configLoadResult.status !== "invalid") {
      return;
    }
    warnedInvalidConfig = true;
    ctx.ui?.notify(
      `Invalid codemode config ${configLoadResult.path}: ${configLoadResult.error}. Falling back to defaults.`,
      "warning",
    );
  };

  pi.on("session_start", (_event, ctx) => {
    notifyInvalidConfigOnce(ctx);
  });

  const handleBeforeAgentStart = (
    nativeHandler: BeforeAgentStartHandler,
    event: BeforeAgentStartEvent,
    ctx: ExtensionContext,
  ) => {
    notifyInvalidConfigOnce(ctx);

    const activeTools = new Set(pi.getActiveTools());
    if (!activeTools.has(CODEMODE_TOOL_NAME)) {
      latestCustomNamespaceTools = {};
      return nativeHandler(event, ctx);
    }

    const mode = options?.mode ?? (pi.getSettings().codemode?.mode === "only" ? "only" : "on");
    const resolved = resolveCatalog(
      pi.getAllTools(),
      pi.getPendingNamespaces(),
      activeTools,
      mode,
      configLoadResult.config,
    );
    latestCustomNamespaceTools = resolved.customNamespaceTools;

    let inlineSection: string | undefined;
    if (resolved.inlineTools.length > 0) {
      const scratchSections: Record<string, string> = {};
      const inlineOnlyTools: ToolInfo[] = resolved.inlineTools.map((tool) => ({
        ...tool,
        exposure: "direct",
        namespace: undefined,
      }));
      scopedOverride = {
        tools: inlineOnlyTools,
        activeTools: [...inlineOnlyTools.map((tool) => tool.name), CODEMODE_TOOL_NAME],
        pendingNamespaces: [],
      };
      try {
        nativeHandler(
          {
            ...event,
            systemPromptOptions: {
              ...event.systemPromptOptions,
              sections: scratchSections,
            },
          },
          ctx,
        );
      } finally {
        scopedOverride = undefined;
      }
      inlineSection = scratchSections[CODEMODE_TOOL_NAME];
    }

    const discardSections: Record<string, string> = {};
    nativeHandler(
      {
        ...event,
        systemPromptOptions: {
          ...event.systemPromptOptions,
          sections: discardSections,
        },
      },
      ctx,
    );

    const collapsedSection = renderCollapsedNamespacesSection(
      resolved.namespaceGroups,
      configLoadResult.config.maxNamespaceToolNames,
    );
    const finalSection = composeCodemodeSection(inlineSection, collapsedSection);
    if (finalSection) {
      event.systemPromptOptions.sections[CODEMODE_TOOL_NAME] = finalSection;
    } else {
      delete event.systemPromptOptions.sections[CODEMODE_TOOL_NAME];
    }
    return undefined;
  };

  return new Proxy(pi, {
    get(target, property, receiver) {
      if (property === "getAllTools") {
        return () => (scopedOverride ? scopedOverride.tools : target.getAllTools());
      }
      if (property === "getActiveTools") {
        return () => (scopedOverride ? scopedOverride.activeTools : target.getActiveTools());
      }
      if (property === "getPendingNamespaces") {
        return () =>
          scopedOverride ? scopedOverride.pendingNamespaces : target.getPendingNamespaces();
      }
      if (property === "getSettings") {
        return () => {
          const settings = target.getSettings();
          if (!scopedOverride) {
            return settings;
          }
          return {
            ...settings,
            codemode: {
              ...settings.codemode,
              mode: "only",
            },
          };
        };
      }
      if (property === "registerTool") {
        return <TParams extends TSchema, TDetails, TState>(
          tool: ToolDefinition<TParams, TDetails, TState>,
        ) => {
          if (isNativeCodemodeTool(tool)) {
            return target.registerTool(
              wrapCodemodeToolDefinition(tool, () => latestCustomNamespaceTools),
            );
          }
          return target.registerTool(tool);
        };
      }
      if (property === "on") {
        return (event: string, handler: BeforeAgentStartHandler) => {
          if (event === "before_agent_start") {
            return target.on("before_agent_start", (ev, ctx) => {
              handleBeforeAgentStart(handler, ev, ctx);
            });
          }
          return Reflect.apply(target.on, target, [event, handler]);
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export function createCodemodeWithDataExtension(
  options?: CodemodeWithDataOptions,
): ExtensionFactory {
  const nativeFactory = createCodemodeExtension(options);
  return (pi) => {
    const configLoadResult = loadCodemodeCatalogConfig(options?.configPath);
    return nativeFactory(createInterceptingApi(pi, configLoadResult, options));
  };
}

export default createCodemodeWithDataExtension();
