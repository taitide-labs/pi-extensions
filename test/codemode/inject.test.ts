import * as fc from "fast-check";
import { describe, expect, it } from "bun:test";
import { injectDataIntoScript, serializeDataLiteral } from "@/codemode/inject.ts";

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  body: string,
) => () => Promise<unknown>;

async function evaluateScriptBody(body: string): Promise<unknown> {
  const fn = new AsyncFunction(body);
  return fn();
}

function stripLeadingOptionsLine(script: string): string {
  const newlineIndex = script.indexOf("\n");
  const firstLine = (newlineIndex === -1 ? script : script.slice(0, newlineIndex)).replace(
    /\r$/,
    "",
  );
  if (!firstLine.trimStart().startsWith("// @options:")) {
    return script;
  }
  return newlineIndex === -1 ? "" : script.slice(newlineIndex + 1);
}

describe("serializeDataLiteral", () => {
  it("serializes undefined as undefined literal", () => {
    expect(serializeDataLiteral(undefined)).toBe("undefined");
  });

  it("escapes U+2028 and U+2029 so output is always single-line", () => {
    const serialized = serializeDataLiteral("a\u2028b\u2029c");
    expect(serialized).not.toContain("\n");
    expect(serialized).not.toContain("\r");
    expect(serialized).not.toContain("\u2028");
    expect(serialized).not.toContain("\u2029");
    expect(JSON.parse(serialized)).toBe("a\u2028b\u2029c");
  });
});

describe("injectDataIntoScript", () => {
  it("round-trips arbitrary JSON values with zero line offset", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.jsonValue(),
        fc.constantFrom(
          "",
          '// @options: {"max_output_tokens": 1000}\n',
          '  // @options: {"timeout_ms": 5000}\r\n',
        ),
        fc.constantFrom(
          "return data;",
          "// leading comment\nreturn data;",
          "/* block */ return data;",
          "const copy = data;\nreturn copy;",
        ),
        async (payload, optionsPrefix, body) => {
          const source = `${optionsPrefix}${body}`;
          const injected = injectDataIntoScript(source, payload);

          expect(injected.split("\n").length).toBe(source.split("\n").length);

          if (optionsPrefix !== "") {
            expect(injected.startsWith(optionsPrefix)).toBe(true);
          }

          const executableBody = stripLeadingOptionsLine(injected);
          const actual = await evaluateScriptBody(executableBody);
          expect(actual).toEqual(JSON.parse(JSON.stringify(payload)));
        },
      ),
      { numRuns: 100 },
    );
  });

  it("binds data to undefined when omitted", async () => {
    const injected = injectDataIntoScript(
      "return { hasData: typeof data, value: data };",
      undefined,
    );
    const result = await evaluateScriptBody(injected);
    expect(result).toEqual({ hasData: "undefined", value: undefined });
  });

  it("preserves complex multiline strings with quotes, backticks, backslashes and template expressions", async () => {
    const payload = {
      path: "src/example.ts",
      content: "const s = `hello ${world}\\n\\t\"quoted\" 'single'`;\nconst re = /\\d+\\s*/g;\n",
    };
    const injected = injectDataIntoScript("return data;", payload);
    const result = await evaluateScriptBody(injected);
    expect(result).toEqual(payload);
  });

  it("returns empty or whitespace-only code unchanged", () => {
    expect(injectDataIntoScript("", { a: 1 })).toBe("");
    expect(injectDataIntoScript("   \n\t  ", { a: 1 })).toBe("   \n\t  ");
  });

  it("returns options-only script unchanged so native validation rejects it", () => {
    const singleLine = '// @options: {"max_output_tokens": 100}';
    const trailingBlank = '// @options: {"max_output_tokens": 100}\n   \n';
    expect(injectDataIntoScript(singleLine, { a: 1 })).toBe(singleLine);
    expect(injectDataIntoScript(trailingBlank, { a: 1 })).toBe(trailingBlank);
  });

  it("returns scripts with misplaced @options lines unchanged so native validation rejects them", () => {
    const misplacedAfterCode = 'return 1;\n// @options: {"max_output_tokens": 100}';
    const duplicateOptions =
      '// @options: {"max_output_tokens": 100}\n// @options: {"timeout_ms": 1000}\nreturn 1;';
    expect(injectDataIntoScript(misplacedAfterCode, { a: 1 })).toBe(misplacedAfterCode);
    expect(injectDataIntoScript(duplicateOptions, { a: 1 })).toBe(duplicateOptions);
  });
});
