/**
 * @vitest-environment node
 * @see modules/model-provider/specs/model-save-check.feature
 */
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
  projectRequestContext,
  recordProjectCredential,
} from "@langwatch/api/rest";
import {
  type ModelProviderApi,
  type ModelSaveWarning,
  ModelShutDownError,
} from "@langwatch/model-provider-contract";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";

import { createEvaluatorTestApp } from "../../app/__tests__/evaluator.fixture.ts";
import { createEvaluatorRest } from "../evaluator.rest.ts";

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

const configOn = (model: string) => ({
  evaluatorType: "langevals/llm_boolean",
  settings: { model, prompt: "Is it polite?" },
});

async function mount() {
  const { app, repository } = createEvaluatorTestApp({ modelProviders: { checkModelsForSave } });
  await repository.create({
    id: "evaluator_old",
    projectId: "project-1",
    name: "Old",
    slug: "old",
    type: "evaluator",
    config: configOn(STOPPED),
  });
  const hono = createRestRuntime({
    authorization: restTestAuthorization(),
    audit: { record: () => {} },
    identity: {
      authenticate: ({ request }) => {
        recordProjectCredential(request, {
          type: "apiKey",
          apiKeyId: "key-1",
          userId: "user-1",
          organizationId: "organization-1",
          ingestSourceType: null,
          ingestionTemplateId: null,
          project: { id: "project-1", slug: "project-one", teamId: "team-1" } as never,
        });
        return {
          actor: { type: "user", id: "user-1" },
          scope: { tier: "project", id: "project-1" } as const,
        };
      },
    },
  }).mount(createEvaluatorRest().router(), {
    app: () => app,
    credential: "project",
    onError: canonicalErrorResponse,
    middlewareContext: [
      bindMiddlewareContext(projectRequestContext, () => ({
        projectSlug: "project-one",
        viewerUserId: "user-1",
        actorId: "user-1",
      })),
    ],
  });
  const send = async (method: string, path: string, body: unknown) => {
    const response = await hono.fetch(
      new Request(`http://api.test/api/evaluators${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    return { status: response.status, body: await response.json() };
  };
  return { app, send };
}

describe("the evaluators REST family and the model a save names", () => {
  /** @scenario The evaluators API checks a new model */
  it("refuses a stopped model on a create and on a change, and saves nothing", async () => {
    const { app, send } = await mount();

    const created = await send("POST", "", { name: "New", config: configOn(STOPPED) });
    await send("POST", "", { name: "Current", config: configOn("openai/gpt-5-mini") });
    const [current] = (await app.getAll({ projectId: "project-1" })).filter(
      ({ name }) => name === "Current",
    );
    const changed = await send("PUT", `/${current?.id}`, { config: configOn(STOPPED) });

    for (const refused of [created, changed]) {
      expect(refused).toMatchObject({ status: 422, body: { code: "model_shut_down" } });
    }
    const saved = await app.getAll({ projectId: "project-1" });
    expect(saved.map(({ name }) => name).toSorted()).toEqual(["Current", "Old"]);
    expect(saved.find(({ name }) => name === "Current")?.config).toMatchObject({
      settings: { model: "openai/gpt-5-mini" },
    });
  });

  /** @scenario The evaluators API checks a new model */
  it("saves one that stops soon and carries the warning", async () => {
    const { send } = await mount();

    const created = await send("POST", "", { name: "New", config: configOn(STOPS_SOON) });

    expect(created).toMatchObject({ status: 200, body: { name: "New", warnings: [WARNING] } });
  });

  /** @scenario The evaluators API checks a new model */
  it("keeps the stopped model an evaluator already has through a rename and a new prompt", async () => {
    const { send } = await mount();

    const renamed = await send("PUT", "/evaluator_old", { name: "Renamed" });
    const reworded = await send("PUT", "/evaluator_old", {
      config: { ...configOn(STOPPED), settings: { model: STOPPED, prompt: "Is it kind?" } },
    });

    expect(renamed).toMatchObject({ status: 200, body: { name: "Renamed" } });
    expect(reworded.status).toBe(200);
    expect(reworded.body).not.toHaveProperty("warnings");
  });

  /** @scenario Only the model an evaluator runs is judged */
  it("judges the model in the settings, not a leftover beside them", async () => {
    const { send } = await mount();
    const leftover = { ...configOn("openai/gpt-6-luna"), model: STOPPED };
    const stopped = { ...configOn(STOPPED), model: "openai/gpt-6-luna" };

    await expect(send("POST", "", { name: "New", config: leftover })).resolves.toMatchObject({
      status: 200,
    });
    const ignored = {
      evaluatorType: "langevals/llm_boolean",
      model: STOPPED,
      prompt: "Is it polite?",
    };
    await expect(send("POST", "", { name: "Flat", config: ignored })).resolves.toMatchObject({
      status: 200,
    });
    await expect(send("POST", "", { name: "Newer", config: stopped })).resolves.toMatchObject({
      status: 422,
      body: { code: "model_shut_down" },
    });
  });
});
