import { type Static, Type, type TObject, type TString } from "typebox";

const NATIVE_RAW_INPUT_LEAD =
  "Run JavaScript in a sandbox: the input is the raw body of an async function (not JSON, no code fence).";

const CODEMODE_DATA_LEAD =
  "Run JavaScript in a QuickJS sandbox (ES standard library only; no Node/Web APIs, file system, network, or timers): `code` is the raw body of an async function (no code fence, no comments). Top-level `const data` is always bound to `data`—keep `code` for logic, and pass raw strings or payloads containing them (e.g. file contents, patches, shell commands, regexes, or text with backticks/`${...}`/backslashes) in `data` instead of JS string or template literals to avoid escaping in `code`.";

const NATIVE_OPTIONS_PHRASE = "an optional first line `// @options:";
const CODEMODE_DATA_OPTIONS_PHRASE = "an optional first line in `code`: `// @options:";

export type NativeCodemodeSchema = TObject<{ code: TString }>;

export const CODEMODE_DATA_PARAMETERS = Type.Object({
  code: Type.String({
    description: "Body of an async function (no code fence, no comments).",
  }),
  data: Type.Optional(
    Type.Unknown({
      description: "Optional JSON value bound to top-level `const data` (`undefined` if omitted).",
    }),
  ),
});

export type CodemodeDataInput = Static<typeof CODEMODE_DATA_PARAMETERS>;

export function buildCodemodeDescription(nativeDescription: string): string {
  const withDataLead = nativeDescription.startsWith(NATIVE_RAW_INPUT_LEAD)
    ? `${CODEMODE_DATA_LEAD}${nativeDescription.slice(NATIVE_RAW_INPUT_LEAD.length)}`
    : `${CODEMODE_DATA_LEAD}\n${nativeDescription}`;
  return withDataLead.replace(NATIVE_OPTIONS_PHRASE, CODEMODE_DATA_OPTIONS_PHRASE);
}
