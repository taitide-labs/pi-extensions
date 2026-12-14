import {
  type CodemodeExtensionOptions,
  createCodemodeExtension,
  type ExtensionAPI,
  type ExtensionFactory,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { injectDataIntoScript } from "./inject.ts";
import {
  buildCodemodeDescription,
  CODEMODE_DATA_PARAMETERS,
  type CodemodeDataInput,
  type NativeCodemodeSchema,
} from "./prompt.ts";
import { wrapCodemodeRenderCall } from "./render.ts";

const CODEMODE_TOOL_NAME = "codemode";

function isNativeCodemodeTool<TDetails, TState>(
  tool: ToolDefinition<TSchema, TDetails, TState>,
): tool is ToolDefinition<NativeCodemodeSchema, TDetails, TState> {
  return tool.name === CODEMODE_TOOL_NAME;
}

function wrapCodemodeToolDefinition<TDetails, TState>(
  tool: ToolDefinition<NativeCodemodeSchema, TDetails, TState>,
): ToolDefinition<typeof CODEMODE_DATA_PARAMETERS, TDetails, TState> {
  const { prepareArguments: _ignoredPrepareArguments, ...rest } = tool;
  return {
    ...rest,
    description: buildCodemodeDescription(tool.description),
    parameters: CODEMODE_DATA_PARAMETERS,
    constrainedSampling: false,
    execute(toolCallId, params: CodemodeDataInput, signal, onUpdate, ctx) {
      const injectedCode = injectDataIntoScript(params.code, params.data);
      return tool.execute(toolCallId, { code: injectedCode }, signal, onUpdate, ctx);
    },
    renderCall: wrapCodemodeRenderCall(tool.renderCall),
  };
}

function createRegisterToolInterceptingApi(pi: ExtensionAPI): ExtensionAPI {
  return new Proxy(pi, {
    get(target, property, receiver) {
      if (property === "registerTool") {
        return <TParams extends TSchema, TDetails, TState>(
          tool: ToolDefinition<TParams, TDetails, TState>,
        ) => {
          if (isNativeCodemodeTool(tool)) {
            return target.registerTool(wrapCodemodeToolDefinition(tool));
          }
          return target.registerTool(tool);
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export function createCodemodeWithDataExtension(
  options?: CodemodeExtensionOptions,
): ExtensionFactory {
  const nativeFactory = createCodemodeExtension(options);
  return (pi) => nativeFactory(createRegisterToolInterceptingApi(pi));
}

export default createCodemodeWithDataExtension();
