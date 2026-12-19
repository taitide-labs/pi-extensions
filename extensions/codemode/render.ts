import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import type {
  CODEMODE_DATA_PARAMETERS,
  CodemodeDataEntry,
  CodemodeDataInput,
  NativeCodemodeSchema,
} from "./prompt.ts";

const MAX_SUMMARY_KEYS = 4;
const INDENT = "  ";
const PLAIN_KEY = /^[A-Za-z_$][\w$-]*$/;
// Strings that read better as raw text than as escaped JSON.
const NEEDS_RAW_TEXT = /[\n\r\t"\\]/;
// Other control characters (ANSI escapes, NUL, ...) must stay escaped so they cannot drive the terminal.
// oxlint-disable-next-line no-control-regex -- detecting control characters is the purpose of this pattern.
const UNSAFE_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function isRawText(value: string): boolean {
  return NEEDS_RAW_TEXT.test(value) && !UNSAFE_CONTROL.test(value);
}

function formatKey(name: string): string {
  return PLAIN_KEY.test(name) ? name : JSON.stringify(name);
}

export function formatDataSummary(entries: readonly CodemodeDataEntry[]): string {
  let byteLength = 0;
  for (const entry of entries) {
    byteLength += Buffer.byteLength(entry.value, "utf8");
  }
  if (entries.length === 0) {
    return `data: {} (${byteLength}B)`;
  }
  const shownKeys = entries
    .slice(0, MAX_SUMMARY_KEYS)
    .map((entry) => entry.name)
    .join(", ");
  const overflow =
    entries.length > MAX_SUMMARY_KEYS ? `, +${entries.length - MAX_SUMMARY_KEYS}` : "";
  return `data: { ${shownKeys}${overflow} } (${byteLength}B)`;
}

/**
 * Renders `data` entries as an indented key/value list, never truncated, matching the expanded native
 * `code` view. Multiline or escape-heavy strings print as raw text blocks (`| N lines`) so payloads
 * read as written instead of as escaped JSON.
 */
export function formatDataExpanded(entries: readonly CodemodeDataEntry[]): string {
  if (entries.length === 0) {
    return "data: {}";
  }
  const outputLines: string[] = ["data:"];
  for (const entry of entries) {
    const label = `${INDENT}${formatKey(entry.name)}: `;
    if (isRawText(entry.value)) {
      const lines = entry.value.replace(/\r/g, "").replace(/\t/g, "   ").split("\n");
      const header = `| ${lines.length} ${lines.length === 1 ? "line" : "lines"}`;
      outputLines.push(`${label}${header}`);
      for (const line of lines) {
        outputLines.push(`${INDENT}${INDENT}${line}`);
      }
    } else {
      outputLines.push(`${label}${JSON.stringify(entry.value)}`);
    }
  }
  return outputLines.join("\n");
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
      ? theme.fg("muted", formatDataExpanded(args.data))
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
