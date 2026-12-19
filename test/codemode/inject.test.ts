import * as fc from "fast-check";
import { describe, expect, it } from "bun:test";
import { buildDataMap, injectDataIntoScript, serializeDataLiteral } from "@/codemode/inject.ts";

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

describe("buildDataMap", () => {
  it("maps unique entries cleanly including special path names and __proto__", () => {
    const map = buildDataMap([
      { name: "src/a-b.ts", value: "export const a = 1;" },
      { name: "__proto__", value: "literal" },
    ]);
    expect(map["src/a-b.ts"]).toBe("export const a = 1;");
    expect(Object.prototype.hasOwnProperty.call(map, "__proto__")).toBe(true);
    expect(map["__proto__"]).toBe("literal");
  });

  it("rejects duplicate entry names fast instead of silently overwriting", () => {
    expect(() =>
      buildDataMap([
        { name: "old", value: "first" },
        { name: "old", value: "second" },
      ]),
    ).toThrow(/Duplicate data entry name/);
  });
});

describe("injectDataIntoScript", () => {
  it("round-trips arbitrary named string entries with zero line offset", async () => {
    const uniqueEntriesArb = fc.uniqueArray(
      fc.record({
        name: fc.string({ minLength: 1, maxLength: 24 }),
        value: fc.string({ maxLength: 80 }),
      }),
      { selector: (entry) => entry.name, maxLength: 8 },
    );

    await fc.assert(
      fc.asyncProperty(
        uniqueEntriesArb,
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
        async (entries, optionsPrefix, body) => {
          const source = `${optionsPrefix}${body}`;
          const injected = injectDataIntoScript(source, entries);

          expect(injected.split("\n").length).toBe(source.split("\n").length);

          if (optionsPrefix !== "") {
            expect(injected.startsWith(optionsPrefix)).toBe(true);
          }

          const executableBody = stripLeadingOptionsLine(injected);
          const actual = (await evaluateScriptBody(executableBody)) as Record<string, string>;
          expect(Object.keys(actual).toSorted()).toEqual(
            entries.map((entry) => entry.name).toSorted(),
          );
          for (const entry of entries) {
            expect(actual[entry.name]).toBe(entry.value);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it("binds data to an empty object when omitted", async () => {
    const injected = injectDataIntoScript(
      "return { type: typeof data, keys: Object.keys(data) };",
      undefined,
    );
    const result = await evaluateScriptBody(injected);
    expect(result).toEqual({ type: "object", keys: [] });
  });

  it("preserves complex multiline strings with quotes, backticks, backslashes, regexes, and path names", async () => {
    const entries = [
      {
        name: "src/a-b.ts",
        value: "const s = `hello ${world}\\n\\t\"quoted\" 'single'`;\nconst re = /\\d+\\s*/g;\n",
      },
      {
        name: "__proto__",
        value: "safe",
      },
    ];
    const injected = injectDataIntoScript(
      "return { content: data['src/a-b.ts'], proto: Object.prototype.hasOwnProperty.call(data, '__proto__') ? data['__proto__'] : null };",
      entries,
    );
    const result = await evaluateScriptBody(injected);
    expect(result).toEqual({
      content: entries[0]?.value,
      proto: "safe",
    });
  });

  it("returns empty or whitespace-only code unchanged", () => {
    expect(injectDataIntoScript("", [{ name: "a", value: "1" }])).toBe("");
    expect(injectDataIntoScript("   \n\t  ", [{ name: "a", value: "1" }])).toBe("   \n\t  ");
  });

  it("returns options-only script unchanged so native validation rejects it", () => {
    const singleLine = '// @options: {"max_output_tokens": 100}';
    const trailingBlank = '// @options: {"max_output_tokens": 100}\n   \n';
    expect(injectDataIntoScript(singleLine, [{ name: "a", value: "1" }])).toBe(singleLine);
    expect(injectDataIntoScript(trailingBlank, [{ name: "a", value: "1" }])).toBe(trailingBlank);
  });

  it("returns scripts with misplaced @options lines unchanged so native validation rejects them", () => {
    const misplacedAfterCode = 'return 1;\n// @options: {"max_output_tokens": 100}';
    const duplicateOptions =
      '// @options: {"max_output_tokens": 100}\n// @options: {"timeout_ms": 1000}\nreturn 1;';
    expect(injectDataIntoScript(misplacedAfterCode, [{ name: "a", value: "1" }])).toBe(
      misplacedAfterCode,
    );
    expect(injectDataIntoScript(duplicateOptions, [{ name: "a", value: "1" }])).toBe(
      duplicateOptions,
    );
  });
});
