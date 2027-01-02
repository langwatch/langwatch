/**
 * @see modules/model-provider/specs/model-save-check.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { ModelProviderApi, ModelSaveWarning } from "@langwatch/model-provider-contract";
import {
  NotFoundError,
  type PromptSyncResult,
  type VersionedPrompt,
} from "@langwatch/prompt-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { MemoryPromptRepositories } from "../../repositories/memory/memory.prompt.repositories.ts";
import { PromptTagService } from "../../services/prompt-tag.service.ts";
import { PromptVersionService } from "../../services/prompt-version.service.ts";
import { PromptService } from "../../services/prompt.service.ts";
import {
  buildPromptApp,
  mountPromptRest,
  PROMPT_TEST_ORGANIZATION,
  PROMPT_TEST_PROJECT,
} from "./prompt-rest.harness.ts";

const NOW = new Date("2026-12-23T00:00:00.000Z");
const STOPPED = "openai/gpt-5";
const STOPS_SOON = "openai/gpt-5.4-nano";
const WARNING: ModelSaveWarning = {
  code: "model_shutting_down",
  message: "GPT-5.4 Nano shuts down on 1 April 2027. Pick another model before then.",
  model: STOPS_SOON,
  shutDownOn: "2027-04-01",
};

const STOPPED_WARNING: ModelSaveWarning = {
  code: "model_shut_down",
  message:
    "GPT-5 shut down on 11 December 2026. Pick another model, for example openai/gpt-6.2-sol.",
  model: STOPPED,
  shutDownOn: "2026-12-11",
  replacement: "openai/gpt-6.2-sol",
};

/** The model provider module's answer: a warning, or nothing for a model the prompt had. */
const checkModelsForSave: ModelProviderApi["checkModelsForSave"] = async ({
  models,
  savedModels,
  whenShutDown,
}) => {
  if (whenShutDown !== "warn") throw new Error("a prompt asks for a warning, never a refusal");
  const added = models.filter((model) => !savedModels.includes(model));
  return [STOPPED_WARNING, WARNING].filter(({ model }) => added.includes(model));
};

const promptOn = (model: string): VersionedPrompt => ({
  id: "prompt_1",
  name: "Checkout agent",
  handle: "checkout-agent",
  scope: "PROJECT",
  version: 2,
  versionId: "prompt_version_2",
  model,
  prompt: "Be brief.",
  projectId: PROMPT_TEST_PROJECT,
  organizationId: PROMPT_TEST_ORGANIZATION,
  messages: [],
  authorId: null,
  inputs: [],
  outputs: [{ identifier: "output", type: "str" }],
  updatedAt: NOW,
  createdAt: NOW,
  versionCreatedAt: NOW,
  tags: [],
  parameters: {},
});

/** Every public door that writes a prompt's model. */
function savesOver(request: ReturnType<typeof mountPromptRest>["request"]) {
  const send = async (method: string, path: string, body: unknown) => {
    const response = await request(`/api/prompts${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  return {
    create: (model: string) => send("POST", "", { handle: "checkout-agent", prompt: "Hi", model }),
    update: (model: string) =>
      send("PUT", "/checkout-agent", { commitMessage: "New model", model }),
    updateMissing: (model: string) =>
      send("PUT", "/no-such-agent", { commitMessage: "New model", model }),
    sync: (model: string) =>
      send("POST", "/checkout-agent/sync", {
        configData: {
          model,
          prompt: "Be brief.",
          messages: [],
          inputs: [],
          outputs: [{ identifier: "output", type: "str" }],
        },
        localVersion: 2,
      }),
  };
}

/** The prompts a door wrote, in memory: what a save answers is read back from the store. */
function storedPrompts(): PromptService {
  const repositories = MemoryPromptRepositories.create();
  return PromptService.create({
    repository: repositories.configs,
    versionService: PromptVersionService.create(),
    tagRepository: repositories.tagAssignments,
    promptTagRepository: repositories.tags,
    tagService: PromptTagService.create(repositories.tags),
    modelProviders: createApiFixture<ModelProviderApi>(),
  });
}

function mount({
  savedModel = "openai/gpt-6-luna",
  syncAction = "updated",
}: { savedModel?: string; syncAction?: PromptSyncResult["action"] } = {}) {
  const app = buildPromptApp(
    createApiFixture<PromptService>({
      // As the sync does: it asks before a write, and an unchanged prompt has none.
      syncPrompt: async ({ beforeSave }) => {
        if (syncAction === "updated") await beforeSave?.(promptOn(savedModel));
        return { action: syncAction };
      },
    }),
    createApiFixture<AuthzApi>(),
    createApiFixture<ModelProviderApi>({ checkModelsForSave }),
  );
  vi.spyOn(app, "findByIdOrHandle").mockImplementation(async ({ idOrHandle }) =>
    idOrHandle === "checkout-agent" ? promptOn(savedModel) : null,
  );
  vi.spyOn(app, "createWithTags").mockResolvedValue(promptOn(savedModel));
  vi.spyOn(app, "updateWithTags").mockImplementation(async ({ idOrHandle }) => {
    if (idOrHandle !== "checkout-agent") throw new NotFoundError("Prompt config not found.");
    return promptOn(savedModel);
  });
  return savesOver(mountPromptRest({ app }).request);
}

describe("the prompts REST family and the model a save names", () => {
  /** @scenario The prompts API saves a prompt on a stopped model and warns about it */
  it.each(["create", "update", "sync"] as const)(
    "stores a prompt on a stopped model on %s, with the warning",
    async (door) => {
      const app = buildPromptApp(
        storedPrompts(),
        createApiFixture<AuthzApi>(),
        createApiFixture<ModelProviderApi>({ checkModelsForSave }),
      );
      const { request } = mountPromptRest({ app });
      const saves = savesOver(request);
      if (door === "update") await saves.create("openai/gpt-6-luna");

      await expect(saves[door](STOPPED)).resolves.toMatchObject({
        status: 200,
        body: { warnings: [STOPPED_WARNING] },
      });
      const stored = await request("/api/prompts/checkout-agent");
      await expect(stored.json()).resolves.toMatchObject({ model: STOPPED });
    },
  );

  /** @scenario The prompts API checks a new model */
  it.each(["create", "update", "sync"] as const)(
    "carries the warning of one that stops soon on %s",
    async (door) => {
      await expect(mount()[door](STOPS_SOON)).resolves.toMatchObject({
        status: 200,
        body: { warnings: [WARNING] },
      });
    },
  );

  /** @scenario The prompts API checks a new model */
  it.each(["update", "sync"] as const)(
    "lets a prompt that already ran on it through on %s",
    async (door) => {
      const { status, body } = await mount({ savedModel: STOPPED })[door](STOPPED);

      expect(status).toBe(200);
      expect(body).not.toHaveProperty("warnings");
    },
  );

  /** @scenario A sync that writes nothing says nothing of the model */
  it.each(["up_to_date", "conflict"] as const)(
    "answers a sync that ends %s as it is, whatever model the file names",
    async (syncAction) => {
      for (const model of [STOPPED, STOPS_SOON]) {
        await expect(mount({ syncAction }).sync(model)).resolves.toEqual({
          status: 200,
          body: { action: syncAction },
        });
      }
    },
  );

  /** @scenario A change to an item that does not exist says so, whatever its model */
  it("answers that there is no such prompt before it judges the model", async () => {
    await expect(mount().updateMissing(STOPPED)).resolves.toMatchObject({ status: 404 });
  });
});
