import type { ExtensionContext, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { loadKnowledgeCutoffConfig, resolveKnowledgeCutoff } from "./config.ts";

const KNOWLEDGE_CUTOFF_SECTION_NAME = "knowledge_cutoff";

export interface KnowledgeCutoffExtensionOptions {
  readonly configPath?: string;
}

export function createKnowledgeCutoffExtension(
  options?: KnowledgeCutoffExtensionOptions,
): ExtensionFactory {
  return (pi) => {
    const configLoadResult = loadKnowledgeCutoffConfig(options?.configPath);
    let warnedInvalidConfig = false;

    const notifyInvalidConfigOnce = (ctx: ExtensionContext) => {
      if (warnedInvalidConfig || configLoadResult.status !== "invalid") {
        return;
      }
      warnedInvalidConfig = true;
      ctx.ui?.notify(
        `Invalid knowledge-cutoff config ${configLoadResult.path}: ${configLoadResult.error}. Skipping knowledge cutoff injection.`,
        "warning",
      );
    };

    pi.on("session_start", (_event, ctx) => {
      notifyInvalidConfigOnce(ctx);
    });

    pi.on("before_agent_start", (event, ctx) => {
      notifyInvalidConfigOnce(ctx);
      const activeModel = event.systemPromptOptions.model ?? ctx.model;
      const cutoff = resolveKnowledgeCutoff(activeModel, configLoadResult.config);
      if (cutoff !== undefined) {
        event.systemPromptOptions.sections[KNOWLEDGE_CUTOFF_SECTION_NAME] = cutoff;
      } else {
        delete event.systemPromptOptions.sections[KNOWLEDGE_CUTOFF_SECTION_NAME];
      }
    });
  };
}

export default createKnowledgeCutoffExtension();
