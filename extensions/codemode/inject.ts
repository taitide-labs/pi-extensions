import type { CodemodeDataEntry } from "./prompt.ts";

const OPTIONS_DIRECTIVE_PREFIX = "// @options:";
const LINE_SEPARATOR_PATTERN = /\u2028|\u2029/g;

function escapeLineSeparators(match: string): string {
  return match === "\u2028" ? "\\u2028" : "\\u2029";
}

export function serializeDataLiteral(data: unknown): string {
  if (data === undefined) {
    return "undefined";
  }
  const serialized = JSON.stringify(data);
  if (serialized === undefined) {
    return "undefined";
  }
  return serialized.replace(LINE_SEPARATOR_PATTERN, escapeLineSeparators);
}

export function buildDataMap(entries?: readonly CodemodeDataEntry[]): Record<string, string> {
  const map: Record<string, string> = {};
  if (!entries) {
    return map;
  }
  for (const entry of entries) {
    if (Object.prototype.hasOwnProperty.call(map, entry.name)) {
      throw new Error(`Duplicate data entry name: "${entry.name}"`);
    }
    Object.defineProperty(map, entry.name, {
      value: entry.value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return map;
}

function hasMisplacedOptionsDirective(lines: readonly string[]): boolean {
  for (const line of lines.slice(1)) {
    if (line.trimStart().startsWith(OPTIONS_DIRECTIVE_PREFIX)) {
      return true;
    }
  }
  return false;
}

function formatDataBindingExpression(entries?: readonly CodemodeDataEntry[]): string {
  const dataMap = buildDataMap(entries);
  const literal = serializeDataLiteral(dataMap);
  if (literal.includes('"__proto__":')) {
    return `JSON.parse(${serializeDataLiteral(literal)})`;
  }
  return literal;
}

function formatCustomNamespaceApiProxy(
  customNamespaceTools?: Readonly<Record<string, readonly string[]>>,
): string {
  if (!customNamespaceTools) {
    return "";
  }
  const entries = Object.entries(customNamespaceTools).filter(([, tools]) => tools.length > 0);
  if (entries.length === 0) {
    return "";
  }
  const serializedMap = serializeDataLiteral(Object.fromEntries(entries));
  return `const api = ((__n, __m) => (...__a) => __n(...__a.flatMap((__x) => typeof __x === "string" && Object.prototype.hasOwnProperty.call(__m, __x) ? __m[__x] : __x && typeof __x === "object" && typeof __x.namespace === "string" && Object.prototype.hasOwnProperty.call(__m, __x.namespace) ? __m[__x.namespace] : [__x])))(globalThis.api, ${serializedMap}); `;
}

export function injectDataIntoScript(
  code: string,
  data?: readonly CodemodeDataEntry[],
  customNamespaceTools?: Readonly<Record<string, readonly string[]>>,
): string {
  if (code.trim() === "") {
    return code;
  }

  const lines = code.split("\n");
  if (hasMisplacedOptionsDirective(lines)) {
    return code;
  }

  const declarationPrefix = `const data = ${formatDataBindingExpression(data)}; ${formatCustomNamespaceApiProxy(customNamespaceTools)}`;
  const [rawFirstLine = ""] = lines;
  const firstLine = rawFirstLine.replace(/\r$/, "");

  if (!firstLine.trimStart().startsWith(OPTIONS_DIRECTIVE_PREFIX)) {
    return `${declarationPrefix}${code}`;
  }

  const firstNewlineIndex = code.indexOf("\n");
  if (firstNewlineIndex === -1) {
    return code;
  }

  const body = code.slice(firstNewlineIndex + 1);
  if (body.trim() === "") {
    return code;
  }

  const optionsLineWithNewline = code.slice(0, firstNewlineIndex + 1);
  return `${optionsLineWithNewline}${declarationPrefix}${body}`;
}
