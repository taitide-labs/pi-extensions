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

function hasMisplacedOptionsDirective(lines: readonly string[]): boolean {
  for (const line of lines.slice(1)) {
    if (line.trimStart().startsWith(OPTIONS_DIRECTIVE_PREFIX)) {
      return true;
    }
  }
  return false;
}

function formatDataBindingExpression(data: unknown): string {
  const literal = serializeDataLiteral(data);
  if (literal.includes('"__proto__":')) {
    return `JSON.parse(${serializeDataLiteral(literal)})`;
  }
  return literal;
}

export function injectDataIntoScript(code: string, data: unknown): string {
  if (code.trim() === "") {
    return code;
  }

  const lines = code.split("\n");
  if (hasMisplacedOptionsDirective(lines)) {
    return code;
  }

  const declarationPrefix = `const data = ${formatDataBindingExpression(data)}; `;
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
