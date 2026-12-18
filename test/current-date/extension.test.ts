import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxAssistantMessage,
  getCurrentSystemPrompt,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { registerFauxProvider } from "@earendil-works/pi-ai/compat";
import {
  createAgentSession,
  DefaultResourceLoader,
  type ExtensionFactory,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "bun:test";
import * as fc from "fast-check";
import createDefaultCurrentDateExtension, {
  createCurrentDateExtension,
  formatLocalDate,
} from "@/current-date/index.ts";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-current-date-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function createSessionWithExtension(
  cwd: string,
  agentDir: string,
  extensionFactory: ExtensionFactory,
) {
  const settingsManager = SettingsManager.inMemory({});
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    extensionFactories: [extensionFactory],
  });
  await resourceLoader.reload();

  const provider = registerFauxProvider({
    models: [{ id: "faux-model", name: "Faux Model" }],
  });
  const model = provider.getModel();

  const { session } = await createAgentSession({
    cwd,
    agentDir,
    model,
    thinkingLevel: "off",
    resourceLoader,
    sessionManager: SessionManager.inMemory(cwd),
    settingsManager,
  });
  session.modelRuntime.registerProvider(model.provider, {
    baseUrl: model.baseUrl,
    apiKey: "faux-key",
    api: provider.api,
    models: provider.models.map((registeredModel) => ({
      id: registeredModel.id,
      name: registeredModel.name,
      api: registeredModel.api,
      reasoning: registeredModel.reasoning,
      input: registeredModel.input,
      cost: registeredModel.cost,
      contextWindow: registeredModel.contextWindow,
      maxTokens: registeredModel.maxTokens,
      baseUrl: registeredModel.baseUrl,
    })),
  });
  await session.modelRuntime.setRuntimeApiKey(model.provider, "faux-key");

  return { session, provider };
}

describe("formatLocalDate", () => {
  it("pads single-digit months and days using local calendar components", () => {
    expect(formatLocalDate(new Date(2026, 0, 5, 0, 5, 30))).toBe("2026-01-05");
    expect(formatLocalDate(new Date(2026, 11, 19, 23, 59, 59))).toBe("2026-12-19");
  });

  it("is invariant to time of day and always produces YYYY-MM-DD", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1970, max: 2100 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 28 }),
        fc.integer({ min: 0, max: 23 }),
        fc.integer({ min: 0, max: 59 }),
        fc.integer({ min: 0, max: 59 }),
        (year, month, day, hour, minute, second) => {
          const morning = formatLocalDate(new Date(year, month - 1, day, 0, 0, 0));
          const randomTime = formatLocalDate(new Date(year, month - 1, day, hour, minute, second));
          expect(randomTime).toMatch(/^\d{4}-\d{2}-\d{2}$/);
          expect(randomTime).toBe(morning);
        },
      ),
    );
  });
});

describe("current-date extension end-to-end", () => {
  it("freezes current_date at load time across midnight and updates only when reloaded", async () => {
    const cwd = createTempDir();
    const agentDir = createTempDir();
    let currentTime = new Date(2026, 11, 19, 0, 15, 0);
    const extensionFactory = createCurrentDateExtension({ now: () => currentTime });

    const { session, provider } = await createSessionWithExtension(cwd, agentDir, extensionFactory);

    const seenSystemPrompts: string[] = [];
    const seenSystemMessageCounts: number[] = [];

    provider.setResponses([
      (context: TranscriptContext) => {
        seenSystemPrompts.push(getCurrentSystemPrompt(context.messages) ?? "");
        seenSystemMessageCounts.push(
          context.messages.filter((message) => message.role === "system").length,
        );
        return fauxAssistantMessage("turn 1");
      },
      (context: TranscriptContext) => {
        seenSystemPrompts.push(getCurrentSystemPrompt(context.messages) ?? "");
        seenSystemMessageCounts.push(
          context.messages.filter((message) => message.role === "system").length,
        );
        return fauxAssistantMessage("turn 2");
      },
      (context: TranscriptContext) => {
        seenSystemPrompts.push(getCurrentSystemPrompt(context.messages) ?? "");
        seenSystemMessageCounts.push(
          context.messages.filter((message) => message.role === "system").length,
        );
        return fauxAssistantMessage("turn 3");
      },
    ]);

    try {
      await session.prompt("hello 1");

      currentTime = new Date(2026, 11, 19, 23, 59, 59);
      await session.prompt("hello 2");

      currentTime = new Date(2026, 11, 20, 0, 0, 1);
      await session.prompt("hello 3");

      expect(seenSystemPrompts[0]).toContain("<current_date>\n2026-12-19\n</current_date>");
      expect(seenSystemPrompts[1]).toBe(seenSystemPrompts[0]);
      expect(seenSystemPrompts[2]).toBe(seenSystemPrompts[0]);

      // Neither same-day turns nor crossing midnight emit any system patch.
      expect(seenSystemMessageCounts).toEqual([1, 1, 1]);
    } finally {
      session.dispose();
      provider.unregister();
    }

    // Reloading/reinitializing the extension picks up the new date.
    const reloaded = await createSessionWithExtension(cwd, agentDir, extensionFactory);
    let reloadedPrompt = "";
    reloaded.provider.setResponses([
      (context: TranscriptContext) => {
        reloadedPrompt = getCurrentSystemPrompt(context.messages) ?? "";
        return fauxAssistantMessage("reloaded");
      },
    ]);

    try {
      await reloaded.session.prompt("after reload");
      expect(reloadedPrompt).toContain("<current_date>\n2026-12-20\n</current_date>");
    } finally {
      reloaded.session.dispose();
      reloaded.provider.unregister();
    }
  });

  it("exports a working default extension factory", async () => {
    const cwd = createTempDir();
    const agentDir = createTempDir();
    const { session, provider } = await createSessionWithExtension(
      cwd,
      agentDir,
      createDefaultCurrentDateExtension,
    );

    let capturedPrompt = "";
    provider.setResponses([
      (context: TranscriptContext) => {
        capturedPrompt = getCurrentSystemPrompt(context.messages) ?? "";
        return fauxAssistantMessage("ok");
      },
    ]);

    try {
      await session.prompt("check default");
      expect(capturedPrompt).toContain(
        `<current_date>\n${formatLocalDate(new Date())}\n</current_date>`,
      );
    } finally {
      session.dispose();
      provider.unregister();
    }
  });
});
