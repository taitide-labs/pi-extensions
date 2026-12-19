import { type Static, Type, type TObject, type TString } from "typebox";

export type NativeCodemodeSchema = TObject<{ code: TString }>;

const CODEMODE_DATA_ENTRY = Type.Object({
  name: Type.String({ minLength: 1 }),
  value: Type.String(),
});

export type CodemodeDataEntry = Static<typeof CODEMODE_DATA_ENTRY>;

export const CODEMODE_DATA_PARAMETERS = Type.Object({
  data: Type.Optional(
    Type.Array(CODEMODE_DATA_ENTRY, {
      description:
        "Optional named strings bound to top-level `const data: Record<string, string>` (keyed by `name`; `{}` when omitted). Pass multiline text, regexes, shell/code snippets, or strings with quotes, backslashes, backticks, newlines, or `${...}` here.",
    }),
  ),
  code: Type.String({
    description:
      "Body of an async function (logic only, no code fence; put string payloads in `data`).",
  }),
});

export type CodemodeDataInput = Static<typeof CODEMODE_DATA_PARAMETERS>;

export const CODEMODE_DESCRIPTION = `Run JavaScript in a QuickJS sandbox as the body of an async function (top-level \`await\` and \`return\` work). The sandbox has only the ES standard library—no Node/Web APIs, file system, network, or timers; scripts reach the outside world only through \`tools\`.

## Scripts

Separate logic (\`code\`) from string payloads (\`data\`) to avoid nested JSON/JS/embedded-syntax escaping. Keep \`code\` and output compact without comments.

A script may start with an options directive. It must be the first line of \`code\`; an options directive anywhere else fails the call before the script runs:

\`\`\`js
// @options: {"max_output_tokens": 10000, "timeout_ms": 60000}
\`\`\`

- \`max_output_tokens\` (default \`10000\`): limits the output. Longer output keeps its start and end, and the full text is written to a temp file whose path is included in the result.
- \`timeout_ms\` (unset by default): hard deadline in milliseconds for the whole script, including any wait for a free worker.

The result starts with \`Script completed\` or \`Script failed\`, the wall time, and the output. Only output from \`return\`, \`text()\`, \`image()\`, and \`console.log()\` reaches you: text and image items appear in call order, each on its own line. When the output has more than one text item (from \`text()\` or \`return\`), each starts with a \`==> text N/M <==\` line, so there is no need to concatenate separators manually. Log calls follow in one \`<console_output>\` block with one line per call. A failed script keeps its partial output, followed by \`Script error:\` and the error.

Tool calls are real: calls made before a failure are not undone. Calls still running when the script ends are cancelled, and unawaited promises are discarded.

## Globals

The TypeScript declarations below describe the runtime API signatures only (scripts themselves must be JavaScript). Every global is synchronous unless it returns a \`Promise\`:

\`\`\`ts
type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
type Base64DataUrl = \`data:\${string};base64,\${string}\`;
type ImageInput = Base64DataUrl | { image_url: Base64DataUrl } | { type: "image"; data: string; mimeType: string };
type ApiQuery = string | { query: string; namespace?: string; limit?: number } | { namespace: string };

declare const data: Record<string, string>;
declare const tools: Record<string, (args: Record<string, unknown>) => Promise<unknown>>;
declare function api(...queries: ApiQuery[]): Promise<string>;
declare function text(value: unknown): void;
declare function image(value: ImageInput): void;
declare const console: { log(...args: unknown[]): void };
declare function store(key: string, value: JsonValue | undefined): void;
declare function load(key: string): JsonValue | undefined;
declare function exit(): never;
\`\`\`

- \`text(value)\`: appends a text item to the output (may be called multiple times). Strings are added raw; other values are JSON-serialized (escaping newlines and quotes), so emit multiline string fields via separate \`text()\` calls instead of returning a wrapper object.
- Top-level \`return value\`: ends the script and appends any non-\`undefined\` value like \`text(value)\`.
- \`image(value)\`: appends an image (PNG, JPEG, GIF, or WebP; remote URLs are not supported). Each image is also saved to a temp file, and the result names the path before the image.
- \`console.log(...)\`: appends a log line with arguments joined by spaces; \`info\`, \`warn\`, \`error\`, and \`debug\` behave the same.
- \`exit()\`: ends the script immediately and successfully.

## Call tools

Callable tools are listed in the \`<codemode>\` section and among declared tools; before first use of a collapsed tool, call \`await api(...)\` to inspect its signature.

- Tools with an output schema resolve to a structured value. \`bash\` resolves to \`{ output, truncated, full_output_path?, full_output_error?, exit_code, wall_time_seconds }\`, also for non-zero exit codes; its \`output\` holds up to 1 MiB, and longer output keeps its first and last 512 KiB around an omission marker, with \`truncated\` set and the full output in \`full_output_path\`.
- MCP tools resolve to their \`CallToolResult\`, including \`isError\` and \`structuredContent\`.
- \`read\` resolves to the file's text, or for an image to an image block \`{ type: "image", data, mimeType, note }\` that \`image()\` accepts. \`data\` is the base64 image data and \`note\` is the accompanying text (such as resize hints).
- Other tools, such as \`edit\` and \`write\`, resolve to their text output.

A call that fails, is blocked, or receives invalid arguments rejects with an \`Error\` carrying the tool's error text; an uncaught rejection aborts the script and cancels in-flight calls. Default to \`Promise.allSettled()\` for independent concurrent calls so partial successes are kept.

## Find tools

\`await api(...queries)\` accepts multiple arguments in one call (e.g. \`return await api("github", { query: "latest release" })\`) and answers in compact signatures (\`…\` marks truncated text). Each argument is one of:

- a namespace, in any spelling (\`mcp__github\`, \`github\`, \`GitHub\`): its tools' signatures, or the names of its tools when they would take more than about 6,000 characters;
- a tool by name (\`mcp__github__get_me\`, \`github.get_me\`, or \`get_me\` for up to five tools of that name): its full description and signature;
- \`{ query, namespace?, limit? }\`: the best matches (default 6), the first two as signatures and the rest one line each; within a namespace small enough to show whole, the entire namespace;
- \`{ namespace }\`: the namespace;
- any other string: a keyword search for it.

## Store values

\`store(key, value)\` keeps a JSON value under a string key for later \`codemode\` calls; storing \`undefined\` deletes the key. \`load(key)\` returns the value, or \`undefined\` if absent. Writes are kept only when the script succeeds and are scoped to the current session branch (persisted across resumed sessions, not shared across sessions).

The store is for small state such as IDs, cursors, or summaries. One value may have at most 262,144 characters of JSON and all values together at most 1,048,576. Do not store image data; show images with \`image()\`, which also saves them to a temp file.`;
