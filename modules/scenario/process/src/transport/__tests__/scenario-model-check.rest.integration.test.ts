/**
 * @see modules/model-provider/specs/model-save-check.feature
 */
import { bindMiddlewareContext, canonicalErrorResponse } from "@langwatch/api/rest";
import {
  type ModelProviderApi,
  type ModelSaveWarning,
  ModelShutDownError,
} from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { createScenarioRest, scenarioRestSurface } from "../scenario.rest.ts";
import {
  createScenarioRestTestApp,
  createScenarioRestTestRuntime,
  PROJECT_ID,
} from "./scenario-rest.harness.ts";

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

const SCENARIO = { name: "Refund", situation: "A customer asks for a refund" };

async function mount() {
  const { app } = await createScenarioRestTestApp({ modelProviders: { checkModelsForSave } });
  const { runtime, projectContext } = createScenarioRestTestRuntime();
  const hono = runtime.mount(createScenarioRest().router(), {
    app: () => app,
    onError: canonicalErrorResponse,
    middlewareContext: [projectContext, bindMiddlewareContext(scenarioRestSurface, () => null)],
  });
  const send = async (method: string, path: string, body: unknown) => {
    const response = await hono.fetch(
      new Request(`http://api.test/api/scenarios${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    return { status: response.status, body: await response.json() };
  };
  /** One saved before its judge model was shut down, as the platform's own editor saved it. */
  const seed = (judgeModel: string | null) =>
    app.create(
      {
        projectId: PROJECT_ID,
        ...SCENARIO,
        criteria: [],
        labels: [],
        judgeModel,
        actor: { userId: "user_scenario_rest", label: "user" },
      },
      { id: "user_scenario_rest", label: "user" },
    );
  return { app, seed, send };
}

describe("the scenarios REST family and the models a save names", () => {
  /** @scenario The scenarios API checks a new judge or simulator model */
  it.each(["judgeModel", "simulatorModel"])(
    "refuses a stopped %s, saving nothing",
    async (field) => {
      const { app, seed, send } = await mount();
      const { id } = await seed(null);

      const answers = [
        await send("POST", "", { ...SCENARIO, [field]: STOPPED }),
        await send("PUT", `/${id}`, { [field]: STOPPED }),
        await send("PATCH", `/${id}`, { [field]: STOPPED }),
      ];

      for (const refused of answers) {
        expect(refused).toMatchObject({ status: 422, body: { code: "model_shut_down" } });
      }
      await expect(app.list({ projectId: PROJECT_ID })).resolves.toMatchObject([
        { id, judgeModel: null, simulatorModel: null },
      ]);
    },
  );

  /** @scenario The scenarios API checks a new judge or simulator model */
  it("saves one that stops soon and carries the warning", async () => {
    const { send } = await mount();

    const created = await send("POST", "", { ...SCENARIO, judgeModel: STOPS_SOON });

    expect(created).toMatchObject({
      status: 201,
      body: { judgeModel: STOPS_SOON, warnings: [WARNING] },
    });
  });

  /** @scenario The scenarios API checks a new judge or simulator model */
  it("keeps the stopped model a scenario already has", async () => {
    const { seed, send } = await mount();
    const { id } = await seed(STOPPED);

    const updated = await send("PUT", `/${id}`, { name: "Renamed", judgeModel: STOPPED });

    expect(updated).toMatchObject({ status: 200, body: { name: "Renamed", judgeModel: STOPPED } });
    expect(updated.body).not.toHaveProperty("warnings");
  });
});
