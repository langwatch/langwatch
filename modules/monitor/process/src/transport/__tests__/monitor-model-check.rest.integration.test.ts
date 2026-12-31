/**
 * @vitest-environment node
 * @see modules/model-provider/specs/model-save-check.feature
 */
import {
  type ModelProviderApi,
  type ModelSaveWarning,
  ModelShutDownError,
} from "@langwatch/model-provider-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { errorCodeOf, mountMonitorRest, TEST_PROJECT } from "./monitor-rest.harness.ts";

const NOW = new Date("2026-12-23T00:00:00.000Z");
const STOPPED = "openai/gpt-5";
const STOPS_SOON = "openai/gpt-5.4-nano";
const WARNING: ModelSaveWarning = {
  code: "model_shutting_down",
  message: "GPT-5.4 Nano shuts down on 1 April 2027. Pick another model before then.",
  model: STOPS_SOON,
  shutDownOn: "2027-04-01",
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

const CREATE = {
  name: "Politeness",
  checkType: "langevals/llm_boolean",
  mappings: {},
  evaluatorId: "evaluator-1",
};

const monitorOn = (model: string): MonitorWithEvaluator => ({
  id: "monitor-1",
  projectId: TEST_PROJECT.id,
  experimentId: null,
  evaluatorId: "evaluator-1",
  checkType: CREATE.checkType,
  name: CREATE.name,
  slug: "politeness",
  executionMode: "ON_MESSAGE",
  enabled: true,
  preconditions: [],
  parameters: { model },
  mappings: { mapping: {}, expansions: [] },
  sample: 1,
  level: "trace",
  threadIdleTimeout: null,
  createdAt: NOW,
  updatedAt: NOW,
  evaluator: null,
});

const mount = (savedModel: string) =>
  mountMonitorRest({
    seed: [monitorOn(savedModel)],
    modelProviders: createApiFixture<ModelProviderApi>({ checkModelsForSave }),
  });

describe("the monitors REST family and the model a save names", () => {
  /** @scenario The monitors API checks a new model */
  it("refuses a stopped model on a create and on a change, and saves nothing", async () => {
    const api = mount("openai/gpt-5-mini");
    const parameters = { model: STOPPED };

    const created = await api.post("/api/monitors", { ...CREATE, name: "New", parameters });
    const changed = await api.patch("/api/monitors/monitor-1", { parameters });

    for (const refused of [created, changed]) {
      expect(refused.status).toBe(422);
      await expect(errorCodeOf(refused)).resolves.toBe("model_shut_down");
    }
    await expect(api.app.list({ projectId: TEST_PROJECT.id })).resolves.toMatchObject([
      { id: "monitor-1", parameters: { model: "openai/gpt-5-mini" } },
    ]);
  });

  /** @scenario The monitors API checks a new model */
  it("saves one that stops soon and carries the warning", async () => {
    const parameters = { model: STOPS_SOON };

    const created = await mount(STOPPED).post("/api/monitors", {
      ...CREATE,
      name: "New",
      parameters,
    });

    expect(created.status).toBe(201);
    await expect(created.json()).resolves.toMatchObject({ warnings: [WARNING] });
  });

  /** @scenario The monitors API checks a new model */
  it("switches off a monitor that runs on a stopped model, and keeps that model", async () => {
    const api = mount(STOPPED);

    const off = await api.patch("/api/monitors/monitor-1", {
      enabled: false,
      parameters: { model: STOPPED },
    });

    expect(off.status).toBe(200);
    const body = await off.json();
    expect(body).toMatchObject({ enabled: false, parameters: { model: STOPPED } });
    expect(body).not.toHaveProperty("warnings");
  });

  /** @scenario A change to an item that does not exist says so, whatever its model */
  it("answers that there is no such monitor before it judges the model", async () => {
    const missing = await mount(STOPPED).patch("/api/monitors/no-such-monitor", {
      parameters: { model: STOPPED },
    });

    expect(missing.status).toBe(404);
  });
});
