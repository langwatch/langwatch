/**
 * @see modules/model-provider/specs/model-save-check.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  type ModelProviderApi,
  type ModelSaveWarning,
  ModelShutDownError,
} from "@langwatch/model-provider-contract";
import type { VersionedPrompt } from "@langwatch/prompt-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import type { PromptService } from "../../services/prompt.service.ts";
import {
  buildPromptApp,
  mountPromptRest,
  PROMPT_TEST_ORGANIZATION,
  PROMPT_TEST_PROJECT,
} from "./prompt-rest.harness.ts";

const NOW = new Date("2026-12-23T00:00:00.000Z");
const STOPPED = "openai/gpt-5";
const STOPS_SOON = "openai/gpt-6-luna";
const WARNING: ModelSaveWarning = {
  code: "model_shutting_down",
  message: "GPT-6 Luna shuts down on 14 January 2027. Pick another model before then.",
  model: STOPS_SOON,
  shutDownOn: "2027-01-14",
};

/** The model provider module's answer: a refusal, a warning, or nothing for a model it had. */
const checkModelsForSave: ModelProviderApi["checkModelsForSave"] = async ({
  models,
  savedModels,
}) => {
  const added = models.filter((model) => !savedModels.includes(model));
  if (added.includes(STOPPED)) {
    throw new ModelShutDownError({
      message: "GPT-5 shut down on 11 December 2026. Pick another model.",
      model: STOPPED,
      shutDownOn: "2026-12-11",
    });
  }
  return added.includes(STOPS_SOON) ? [WARNING] : [];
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

function mount({ savedModel = "openai/gpt-5-mini" }: { savedModel?: string } = {}) {
  const app = buildPromptApp(
    createApiFixture<PromptService>(),
    createApiFixture<AuthzApi>(),
    createApiFixture<ModelProviderApi>({ checkModelsForSave }),
  );
  vi.spyOn(app, "findByIdOrHandle").mockImplementation(async ({ idOrHandle }) =>
    idOrHandle === "checkout-agent" ? promptOn(savedModel) : null,
  );
  const create = vi.spyOn(app, "createWithTags").mockResolvedValue(promptOn(savedModel));
  const update = vi.spyOn(app, "updateWithTags").mockResolvedValue(promptOn(savedModel));
  const sync = vi.spyOn(app, "syncAndAnnounce").mockResolvedValue({ action: "up_to_date" });
  const { request } = mountPromptRest({ app });
  const send = async (method: string, path: string, body: unknown) => {
    const response = await request(`/api/prompts${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  return {
    writes: [create, update, sync],
    saves: {
      create: (model: string) => send("POST", "", { handle: "new-agent", prompt: "Hi", model }),
      update: (model: string) =>
        send("PUT", "/checkout-agent", { commitMessage: "New model", model }),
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
    },
  };
}

describe("the prompts REST family and the model a save names", () => {
  /** @scenario The prompts API checks a new model */
  it.each(["create", "update", "sync"] as const)("refuses a stopped model on %s", async (door) => {
    const { saves, writes } = mount();

    await expect(saves[door](STOPPED)).resolves.toMatchObject({
      status: 422,
      body: { code: "model_shut_down" },
    });
    for (const write of writes) expect(write).not.toHaveBeenCalled();
  });

  /** @scenario The prompts API checks a new model */
  it.each(["create", "update", "sync"] as const)(
    "carries the warning of one that stops soon on %s",
    async (door) => {
      await expect(mount().saves[door](STOPS_SOON)).resolves.toMatchObject({
        status: 200,
        body: { warnings: [WARNING] },
      });
    },
  );

  /** @scenario The prompts API checks a new model */
  it.each(["update", "sync"] as const)(
    "lets a prompt that already ran on it through on %s",
    async (door) => {
      const { status, body } = await mount({ savedModel: STOPPED }).saves[door](STOPPED);

      expect(status).toBe(200);
      expect(body).not.toHaveProperty("warnings");
    },
  );
});
