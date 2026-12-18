import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import type {
  CODEMODE_DATA_PARAMETERS,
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

/**
 * Renders `data` as an indented tree, never truncated, matching the expanded native `code` view.
 * Scalars stay JSON literals; multiline or escape-heavy strings print as raw text blocks
 * (`| N lines`) so payloads read as written instead of as escaped JSON.
 */
export function formatDataExpanded(data: unknown): string {
  return formatEntry("data: ", data, "").join("\n");
}

function formatEntry(label: string, value: unknown, indent: string): string[] {
  if (isRawText(value)) {
    const lines = value.replace(/\r/g, "").replace(/\t/g, "   ").split("\n");
    const header = `| ${lines.length} ${lines.length === 1 ? "line" : "lines"}`;
    return [`${indent}${label}${header}`, ...lines.map((line) => `${indent}${INDENT}${line}`)];
  }
  if (value === null || typeof value !== "object" || isEmptyContainer(value)) {
    return [`${indent}${label}${formatInline(value)}`];
  }
  const childIndent = `${indent}${INDENT}`;
  const children = formatChildren(value, childIndent);
  if (label === "- ") {
    // Compact list item: the first child line shares the dash line.
    const [first = "", ...rest] = children;
    return [`${indent}- ${first.slice(childIndent.length)}`, ...rest];
  }
  return [`${indent}${label.trimEnd()}`, ...children];
}

function formatChildren(value: object, indent: string): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item: unknown) => formatEntry("- ", item, indent));
  }
  return Object.entries(value).flatMap(([key, item]: [string, unknown]) =>
    formatEntry(`${PLAIN_KEY.test(key) ? key : JSON.stringify(key)}: `, item, indent),
  );
}

function isRawText(value: unknown): value is string {
  return typeof value === "string" && NEEDS_RAW_TEXT.test(value) && !UNSAFE_CONTROL.test(value);
}

function isEmptyContainer(value: object): boolean {
  return Array.isArray(value) ? value.length === 0 : Object.keys(value).length === 0;
}

function formatInline(value: unknown): string {
  if (Array.isArray(value)) {
    return "[]";
  }
  if (value !== null && typeof value === "object") {
    return "{}";
  }
  return JSON.stringify(value) ?? "undefined";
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
