/**
 * @vitest-environment node
 * What `/api/evaluators` asks a Langy key before online evaluations that are on change model.
 * @see specs/langy/langy-spending-confirmation.feature
 */
import { ConfirmationRequiredError } from "@langwatch/api";
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
  projectRequestContext,
  recordProjectCredential,
  type RestConfirmationGate,
} from "@langwatch/api/rest";
import type { DecisionAsks } from "@langwatch/evaluator-contract";
import type { MonitorRunningEvaluator } from "@langwatch/monitor-contract";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { beforeEach, describe, expect, it } from "vitest";

import { createEvaluatorTestApp } from "../../app/__tests__/evaluator.fixture.ts";
import { spendingChangeWords } from "../../rules/evaluator-spending-card.rules.ts";
import { createEvaluatorRest } from "../evaluator.rest.ts";

const PROJECT = { id: "project-1", slug: "project-one", teamId: "team-1" };
const ADA = { type: "user", id: "user_ada" } as const;
const EVALUATOR = "/api/evaluators/evaluator_1";
const MINI = "openai/gpt-5-mini";
const LARGE = "openai/gpt-5.5";
/** A judge model that answers extra questions in the same request (ADR-240). */
const DECISION = "langwatch/instant-evals";
const TONE = { id: "tone", kind: "boolean", instructions: "Is the reply polite?" } as const;
const TOPIC = { id: "topic", kind: "boolean", instructions: "Is it about an order?" } as const;
const REASONS: NonNullable<DecisionAsks["reasons"]> = {
  options: [
    { name: "wrong_order", description: "The agent changed the wrong order" },
    { name: "rude", description: "The agent was rude" },
  ],
  askWhen: "fail",
};

const judgeOn = (model: string, prompt = "Is the customer angry? {{input}}") => ({
  evaluatorType: "langevals/llm_boolean",
  settings: { model, prompt },
});
/** The smaller model with a text limit, or none. */
const readingUpTo = (max_tokens?: number) => {
  const judge = judgeOn(MINI);
  return max_tokens === undefined
    ? judge
    : { ...judge, settings: { ...judge.settings, max_tokens } };
};
const running = (evaluatorLabel: string | null, id = "monitor_1"): MonitorRunningEvaluator => ({
  id,
  name: "Angry customers",
  evaluatorLabel,
});

type AskCase = [what: string, asks: DecisionAsks, change: string];

type Card = { resource: string; action: string; name: string | null | undefined; starts: unknown };
let cards: Card[];
let hasClicked: boolean;
/** What each click would have been kept under. */
let asked: string[];

const confirmations: RestConfirmationGate = {
  confirm: async ({ resource, action, targets }) => {
    if (hasClicked) return;
    for (const { id, name, starts } of targets) {
      asked.push(id);
      cards.push({ resource, action, name: await name(), starts });
    }
    throw new ConfirmationRequiredError({ message: "Click first.", resource, action });
  },
};

/** The family over the real application, with one judge saved on the smaller model. */
async function mount({
  monitors,
  isLangy = true,
  judge = {},
}: {
  monitors: MonitorRunningEvaluator[];
  isLangy?: boolean;
  /** What the saved judge holds beside the smaller model, on a project that records it. */
  judge?: { model?: string; decisionAsks?: DecisionAsks; evaluatorType?: string };
}) {
  const { model = MINI, decisionAsks, evaluatorType = "langevals/llm_boolean" } = judge;
  const { app } = createEvaluatorTestApp({ running: monitors, editorFlag: model === DECISION });
  await app.create({
    id: "evaluator_1",
    projectId: PROJECT.id,
    name: "Angry judge",
    slug: "angry-judge",
    type: "evaluator",
    config: { ...judgeOn(model), evaluatorType },
    ...(decisionAsks ? { decisionAsks } : {}),
    caller: ADA,
  });

  const runtime = createRestRuntime({
    authorization: restTestAuthorization(),
    audit: { record: () => {} },
    confirmations,
    identity: {
      authenticate: ({ request }) => {
        recordProjectCredential(request, {
          type: "apiKey",
          apiKeyId: "key-1",
          userId: ADA.id,
          organizationId: "organization-1",
          ingestSourceType: null,
          ingestionTemplateId: null,
          ...(isLangy ? { isLangySessionKey: true } : {}),
          project: PROJECT as never,
        });
        return { actor: ADA, scope: { tier: "project", id: PROJECT.id } };
      },
    },
  });
  const hono = runtime.mount(createEvaluatorRest().router(), {
    app: () => app,
    credential: "project",
    onError: canonicalErrorResponse,
    middlewareContext: [
      bindMiddlewareContext(projectRequestContext, () => ({
        projectSlug: PROJECT.slug,
        viewerUserId: ADA.id,
        actorId: ADA.id,
      })),
    ],
  });

  const send = (method: "PUT" | "POST") => (path: string, body: unknown) =>
    hono.fetch(
      new Request(`http://api.test${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  const savedModel = async () => {
    const saved = await app.getById({ id: "evaluator_1", projectId: PROJECT.id });
    return (saved.config as ReturnType<typeof judgeOn>).settings.model;
  };
  return { app, put: send("PUT"), post: send("POST"), savedModel };
}

/** Version 1 judges on the smaller model and carries `production`; version 2 is the larger one. */
async function mountLabelled(monitors: MonitorRunningEvaluator[]) {
  const api = await mount({ monitors });
  const scope = { projectId: PROJECT.id, evaluatorId: "evaluator_1", caller: ADA };
  await api.app.assignLabel({ ...scope, label: "production", version: 1 });
  await api.app.update({
    id: "evaluator_1",
    projectId: PROJECT.id,
    data: { config: judgeOn(LARGE) },
    caller: ADA,
  });
  return api;
}

beforeEach(() => {
  cards = [];
  hasClicked = false;
  asked = [];
});

describe("given a Langy key that saves an evaluator", () => {
  /** @scenario "Changing the model of an evaluator that runs waits for a click" */
  it.each([
    [[running(null)], "1 online evaluation that is on uses it."],
    // A label that points at no version runs the newest one.
    [[running(null), running("staging", "monitor_2")], "2 online evaluations that are on use it."],
  ])("names both models and how many use it, and keeps the saved one", async (monitors, cost) => {
    const { put, savedModel } = await mount({ monitors });

    const refused = await put(EVALUATOR, { config: judgeOn(LARGE) });

    expect(refused.status).toBe(409);
    expect(cards).toEqual([
      {
        resource: "evaluator",
        action: "change",
        name: "Angry judge",
        starts: {
          recordId: "evaluator_1",
          change: `change the judge model from ${MINI} to ${LARGE}`,
          cost,
        },
      },
    ]);
    expect(await savedModel()).toBe(MINI);

    hasClicked = true;
    expect((await put(EVALUATOR, { config: judgeOn(LARGE) })).status).toBe(200);
    expect(await savedModel()).toBe(LARGE);
  });

  /** @scenario "Adding a question to an evaluator that runs waits for a click" */
  it.each<AskCase>([
    ["one question", { questions: [TONE, TOPIC] }, "add the question topic"],
    ["a reason", { questions: [TONE], reasons: REASONS }, "add a question for the reason"],
  ])("asks before it adds %s", async (_what, decisionAsks, change) => {
    const { put } = await mount({
      monitors: [running(null)],
      judge: { model: DECISION, decisionAsks: { questions: [TONE] } },
    });

    const refused = await put(EVALUATOR, { decisionAsks });

    expect(refused.status).toBe(409);
    expect(cards.map(({ starts }) => starts)).toEqual([
      { recordId: "evaluator_1", change, cost: "1 online evaluation that is on uses it." },
    ]);

    hasClicked = true;
    expect((await put(EVALUATOR, { decisionAsks })).status).toBe(200);
  });

  /** @scenario "Raising the text limit of an evaluator that runs waits for a click" */
  it("names both text limits, and lowers one without asking", async () => {
    const { put } = await mount({ monitors: [running(null)] });
    expect((await put(EVALUATOR, { config: readingUpTo(2048) })).status).toBe(200);
    expect(cards).toEqual([]);

    expect((await put(EVALUATOR, { config: readingUpTo(200_000) })).status).toBe(409);
    expect(cards[0]?.starts).toMatchObject({
      change: "raise the text limit of the judge from 2,048 to 200,000 tokens",
    });
  });

  /** @scenario "Raising the text limit of a check whose own default is lower waits for a click" */
  it("counts a text limit left out as the default of its check", async () => {
    const evaluatorType = "ragas/faithfulness";
    const { put } = await mount({ monitors: [running(null)], judge: { evaluatorType } });
    const saveLimit = (max_tokens?: number) =>
      put(EVALUATOR, { config: { ...readingUpTo(max_tokens), evaluatorType } });

    expect((await saveLimit(2048)).status).toBe(200);
    expect((await saveLimit()).status).toBe(200);
    expect(cards).toEqual([]);

    expect((await saveLimit(100_000)).status).toBe(409);
    expect(cards[0]?.starts).toMatchObject({
      change: "raise the text limit of the judge from 2,048 to 100,000 tokens",
    });
  });

  /** @scenario "A click does not cover online evaluations that came to use the evaluator since" */
  it("asks again when another online evaluation took the place of the one it named", async () => {
    const monitors = [running(null)];
    const { put } = await mount({ monitors });
    await put(EVALUATOR, { config: judgeOn(LARGE) });
    monitors.splice(0, 1, running(null, "monitor_2"));
    await put(EVALUATOR, { config: judgeOn(LARGE) });

    expect(cards[0]?.starts).toEqual(cards[1]?.starts);
    expect(new Set(asked).size).toBe(2);
  });

  /** @scenario "Removing a question from an evaluator that runs asks for no click" */
  it("removes and rewords questions without asking", async () => {
    const { put } = await mount({
      monitors: [running(null)],
      judge: { model: DECISION, decisionAsks: { questions: [TONE, TOPIC] } },
    });

    const saves = [
      await put(EVALUATOR, { decisionAsks: { questions: [{ ...TONE, instructions: "Rude?" }] } }),
      await put(EVALUATOR, { decisionAsks: null }),
    ];

    expect(saves.map(({ status }) => status)).toEqual([200, 200]);
    expect(cards).toEqual([]);
  });

  /** @scenario "A save that would be refused shows no card" */
  it("refuses a question for a judge that takes none, with no card", async () => {
    const { put } = await mount({ monitors: [running(null)] });

    const refused = await put(EVALUATOR, { decisionAsks: { questions: [TONE] } });

    expect(refused.status).toBe(422);
    expect(cards).toEqual([]);
  });

  /** @scenario "Changing an evaluator that nothing runs asks for no click" */
  it("saves another model without asking when nothing that is on runs the newest version", async () => {
    const unused = await mount({ monitors: [] });
    const labelled = await mountLabelled([running("production")]);

    const saved = [
      await unused.put(EVALUATOR, { config: judgeOn(LARGE) }),
      await labelled.put(EVALUATOR, { config: judgeOn(MINI) }),
    ];

    expect(saved.map(({ status }) => status)).toEqual([200, 200]);
    expect(cards).toEqual([]);
  });

  /** @scenario "Changing an evaluator that nothing runs asks for no click" */
  it("saves another name or prompt without asking", async () => {
    const { put } = await mount({ monitors: [running(null)] });

    const renamed = await put(EVALUATOR, { name: "Upset judge" });
    const reworded = await put(EVALUATOR, { config: judgeOn(MINI, "Is it rude? {{input}}") });

    expect([renamed.status, reworded.status]).toEqual([200, 200]);
    expect(cards).toEqual([]);
  });

  /** @scenario "A save that would be refused shows no card" */
  it("refuses another evaluator type with no card", async () => {
    const { put } = await mount({ monitors: [running(null)] });

    const refused = await put(EVALUATOR, {
      config: { ...judgeOn(LARGE), evaluatorType: "langevals/llm_score" },
    });

    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.status).not.toBe(409);
    expect(cards).toEqual([]);
  });

  /** @scenario "Other keys switch things on without a click" */
  it("saves for a person's own key without asking", async () => {
    const { put } = await mount({ monitors: [running(null)], isLangy: false });

    expect((await put(EVALUATOR, { config: judgeOn(LARGE) })).status).toBe(200);
    expect(cards).toEqual([]);
  });
});

describe("given a Langy key that points a deploy label", () => {
  const PRODUCTION = `${EVALUATOR}/labels/production`;

  /** @scenario "Pointing a deploy label at a version on another model waits for a click" */
  it("names the label and both models", async () => {
    const { put } = await mountLabelled([running("production"), running(null, "monitor_2")]);

    const refused = await put(PRODUCTION, { version: 2 });

    expect(refused.status).toBe(409);
    expect(cards.map(({ starts }) => starts)).toEqual([
      {
        recordId: "evaluator_1",
        change: `change the judge model of production from ${MINI} to ${LARGE}`,
        cost: "1 online evaluation that is on uses it.",
      },
    ]);

    hasClicked = true;
    expect((await put(PRODUCTION, { version: 2 })).status).toBe(200);
  });

  /** @scenario "Adding a question to an evaluator that runs waits for a click" */
  it("names the question a labelled version would add", async () => {
    const { app, put } = await mount({
      monitors: [running("production")],
      judge: { model: DECISION },
    });
    const scope = { projectId: PROJECT.id, evaluatorId: "evaluator_1", caller: ADA };
    await app.assignLabel({ ...scope, label: "production", version: 1 });
    await app.update({
      id: "evaluator_1",
      projectId: PROJECT.id,
      data: {},
      decisionAsks: { questions: [TONE] },
      caller: ADA,
    });

    expect((await put(PRODUCTION, { version: 2 })).status).toBe(409);
    expect(cards[0]?.starts).toMatchObject({ change: "add the question tone to production" });
  });

  /** @scenario "Raising the text limit of an evaluator that runs waits for a click" */
  it("names the text limit a labelled version, or a restored one, would raise", async () => {
    const { app, put, post } = await mount({ monitors: [running("production"), running(null)] });
    const scope = { projectId: PROJECT.id, evaluatorId: "evaluator_1", caller: ADA };
    const save = { id: "evaluator_1", projectId: PROJECT.id, caller: ADA };
    await app.update({ ...save, data: { config: readingUpTo(2048) } });
    await app.assignLabel({ ...scope, label: "production", version: 2 });

    expect((await put(PRODUCTION, { version: 1 })).status).toBe(409);
    expect((await post(`${EVALUATOR}/versions/1/restore`, {})).status).toBe(409);
    expect(cards.map(({ starts }) => starts)).toEqual([
      expect.objectContaining({
        change: "raise the text limit of the judge of production from 2,048 to 128,000 tokens",
      }),
      expect.objectContaining({
        change: "raise the text limit of the judge from 2,048 to 128,000 tokens",
      }),
    ]);
  });

  /** @scenario "Changing an evaluator that nothing runs asks for no click" */
  it("moves a label that no online evaluation runs without asking", async () => {
    const { put } = await mountLabelled([running(null)]);

    expect((await put(PRODUCTION, { version: 2 })).status).toBe(200);
    expect(cards).toEqual([]);
  });

  /** @scenario "A save that would be refused shows no card" */
  it("refuses a version the evaluator does not have with no card", async () => {
    const { put } = await mountLabelled([running("production")]);

    expect((await put(PRODUCTION, { version: 9 })).status).toBe(404);
    expect(cards).toEqual([]);
  });
});

describe("given an LLM judge that becomes an agent judge on the same model", () => {
  const AGENT = {
    evaluatorType: "langwatch/agent_judge",
    settings: { model: MINI, prompt: "Did the agent tell the truth?", max_tokens: 128_000 },
  };
  const SAVE = { id: "evaluator_1", projectId: PROJECT.id, caller: ADA };
  const SCOPE = { projectId: PROJECT.id, evaluatorId: "evaluator_1", caller: ADA };
  const MORE_CALLS = "make up to 8 model calls a run instead of 1";

  /** @scenario "Making an evaluator that runs an agent judge waits for a click" */
  it("counts the model calls a save adds, and none when it goes back", async () => {
    const { app } = await mount({ monitors: [running(null)] });
    const wordsOf = async (config: typeof AGENT) =>
      spendingChangeWords({ preview: await app.previewUpdate({ ...SAVE, data: { config } }) });

    expect(await wordsOf(AGENT)).toBe(`let the judge ${MORE_CALLS}`);
    await app.update({ ...SAVE, data: { config: AGENT } });
    const back = await app.previewUpdate({ ...SAVE, data: { config: judgeOn(MINI) } });
    expect(spendingChangeWords({ preview: back })).toBe("");
  });

  /** @scenario "Making an evaluator that runs an agent judge waits for a click" */
  it("asks before it labels or restores a version that is one", async () => {
    const { app, put, post } = await mount({ monitors: [running("production"), running(null)] });
    await app.update({ ...SAVE, data: { config: AGENT } });
    await app.update({ ...SAVE, data: { config: judgeOn(MINI) } });
    await app.assignLabel({ ...SCOPE, label: "production", version: 1 });

    expect((await put(`${EVALUATOR}/labels/production`, { version: 2 })).status).toBe(409);
    expect((await post(`${EVALUATOR}/versions/2/restore`, {})).status).toBe(409);
    expect(cards.map(({ starts }) => starts)).toEqual([
      expect.objectContaining({ change: `let the judge of production ${MORE_CALLS}` }),
      expect.objectContaining({ change: `let the judge ${MORE_CALLS}` }),
    ]);
  });
});

describe("given a Langy key that restores an older version", () => {
  const RESTORE = `${EVALUATOR}/versions/1/restore`;

  /** @scenario "Restoring a version on another model waits for a click" */
  it("names both models, and restores after a click", async () => {
    const { post, savedModel } = await mountLabelled([running(null)]);

    expect((await post(RESTORE, {})).status).toBe(409);
    expect(cards.map(({ starts }) => starts)).toEqual([
      {
        recordId: "evaluator_1",
        change: `change the judge model from ${LARGE} to ${MINI}`,
        cost: "1 online evaluation that is on uses it.",
      },
    ]);
    expect(await savedModel()).toBe(LARGE);

    hasClicked = true;
    expect((await post(RESTORE, {})).status).toBe(200);
    expect(await savedModel()).toBe(MINI);
  });

  /** @scenario "Adding a question to an evaluator that runs waits for a click" */
  it("names the question and the reason an older version asked for", async () => {
    const { app, post } = await mount({
      monitors: [running(null)],
      judge: { model: DECISION, decisionAsks: { questions: [TONE], reasons: REASONS } },
    });
    await app.update({
      id: "evaluator_1",
      projectId: PROJECT.id,
      data: {},
      decisionAsks: null,
      caller: ADA,
    });

    expect((await post(RESTORE, {})).status).toBe(409);
    expect(cards[0]?.starts).toMatchObject({
      change: "add the question tone and add a question for the reason",
    });
  });

  /** @scenario "Restoring a version on another model waits for a click" */
  it("refuses a version the evaluator does not have with no card", async () => {
    const { post } = await mountLabelled([running(null)]);

    expect((await post(`${EVALUATOR}/versions/9/restore`, {})).status).toBe(404);
    expect(cards).toEqual([]);
  });

  /** @scenario "Changing an evaluator that nothing runs asks for no click" */
  it("restores without asking when nothing that is on runs the newest version", async () => {
    const { post } = await mountLabelled([running("production")]);

    expect((await post(RESTORE, {})).status).toBe(200);
    expect(cards).toEqual([]);
  });
});
