import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import type {
  CODEMODE_DATA_PARAMETERS,
  CodemodeDataInput,
  NativeCodemodeSchema,
} from "./prompt.ts";

const MAX_SUMMARY_KEYS = 4;
const MAX_EXPANDED_CHARS = 4000;

export function formatDataSummary(data: unknown): string {
  const json = JSON.stringify(data) ?? "undefined";
  const byteLength = Buffer.byteLength(json, "utf8");

  if (data === null) {
    return `data: null (${byteLength}B)`;
  }
  if (Array.isArray(data)) {
    return `data: array(${data.length}) (${byteLength}B)`;
  }
  if (typeof data === "object") {
    const keys = Object.keys(data);
    const shownKeys = keys.slice(0, MAX_SUMMARY_KEYS).join(", ");
    const overflow = keys.length > MAX_SUMMARY_KEYS ? `, +${keys.length - MAX_SUMMARY_KEYS}` : "";
    return `data: { ${shownKeys}${overflow} } (${byteLength}B)`;
  }
  return `data: ${typeof data} (${byteLength}B)`;
}

export function formatDataExpanded(data: unknown): string {
  const pretty = JSON.stringify(data, null, 2) ?? "undefined";
  if (pretty.length <= MAX_EXPANDED_CHARS) {
    return pretty;
  }
  return `${pretty.slice(0, MAX_EXPANDED_CHARS)}\n... (${pretty.length - MAX_EXPANDED_CHARS} more chars)`;
}

export function wrapCodemodeRenderCall<TDetails, TState>(
  nativeRenderCall: ToolDefinition<NativeCodemodeSchema, TDetails, TState>["renderCall"],
): ToolDefinition<typeof CODEMODE_DATA_PARAMETERS, TDetails, TState>["renderCall"] {
  if (!nativeRenderCall) {
    return undefined;
  }
  return (args: CodemodeDataInput, theme, context) => {
    const component = nativeRenderCall(args, theme, context);
    if (args?.data === undefined) {
      return component;
    }
    const dataText = context.expanded
      ? theme.fg("muted", `data:\n${formatDataExpanded(args.data)}`)
      : theme.fg("muted", formatDataSummary(args.data));

    if (component instanceof Container) {
      component.addChild(new Text(dataText, 0, 0));
      return component;
    }
    const container = new Container();
    container.addChild(component);
    container.addChild(new Text(dataText, 0, 0));
    return container;
  };
}
