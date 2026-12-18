import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

const CURRENT_DATE_SECTION_NAME = "current_date";

export interface CurrentDateExtensionOptions {
  readonly now?: () => Date;
}

export function formatLocalDate(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function createCurrentDateExtension(
  options?: CurrentDateExtensionOptions,
): ExtensionFactory {
  const getNow = options?.now ?? (() => new Date());

  return (pi) => {
    const frozenDate = formatLocalDate(getNow());
    pi.on("before_agent_start", (event) => {
      event.systemPromptOptions.sections[CURRENT_DATE_SECTION_NAME] = frozenDate;
    });
  };
}

export default createCurrentDateExtension();
