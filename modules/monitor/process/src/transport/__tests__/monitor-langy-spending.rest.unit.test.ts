/**
 * @vitest-environment node
 * What `/api/monitors` asks a Langy key before it switches an online evaluation on.
 * @see specs/langy/langy-spending-confirmation.feature
 */
import type { AnalyticsApi, LangWatchQLCondition } from "@langwatch/analytics-contract";
import { ConfirmationRequiredError } from "@langwatch/api";
import type { RestConfirmationGate } from "@langwatch/api/rest";
import { evaluatorOverMemory } from "@langwatch/evaluator-process/testing";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import { monitorPeriodConditionsOf, type MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { beforeEach, describe, expect, it } from "vitest";

import { FakeMonitorEvaluators } from "../../app/__tests__/monitor.fixture.ts";
import { spendingChangesOf } from "../../rules/monitor-spending-change.rules.ts";
import { errorCodeOf, mountMonitorRest, TEST_PROJECT } from "./monitor-rest.harness.ts";

const APPLY = "/api/monitors/templates/apply";
const NOW = new Date("2026-12-26T00:00:00.000Z");

const off: MonitorWithEvaluator = {
  id: "monitor-off",
  projectId: TEST_PROJECT.id,
  experimentId: null,
  evaluatorId: "evaluator-1",
  checkType: "langevals/llm_boolean",
  name: "Angry customers",
  slug: "angry-customers",
  executionMode: "ON_MESSAGE",
  enabled: false,
  preconditions: [],
  parameters: { model: "openai/gpt-5-mini" },
  mappings: { mapping: {}, expansions: [] },
  sample: 1,
  level: "trace",
  threadIdleTimeout: null,
  dailyCapUsd: 5,
  createdAt: NOW,
  updatedAt: NOW,
  evaluator: null,
};
const on: MonitorWithEvaluator = { ...off, id: "monitor-on", slug: "on", enabled: true };

const create = {
  name: "Angry customers",
  checkType: "langevals/llm_boolean",
  parameters: { model: "openai/gpt-5-mini" },
  mappings: {},
  evaluatorId: "evaluator-1",
};

type Card = { resource: string; action: string; name: string | null | undefined; starts: unknown };

/** The cards asked for, and the clicks held: `clickYes` answers every card asked so far. */
let cards: (Card & { id: string })[];
let clicks: Set<string>;

const confirmations: RestConfirmationGate = {
  confirm: async ({ resource, action, targets }) => {
    const keyOf = (id: string) => `${resource}:${action}:${id}`;
    const spent = targets.map(({ id }) => clicks.delete(keyOf(id)));
    if (!spent.includes(false)) return;
    for (const { id, name, starts } of targets) {
      cards.push({ id: keyOf(id), resource, action, name: await name(), starts });
    }
    throw new ConfirmationRequiredError({ message: "Click first.", resource, action });
  },
};

const clickYes = () => {
  clicks = new Set(cards.map(({ id }) => id));
};
const shown = (): Card[] => cards.map(({ id: _id, ...card }) => card);

/** The bounds a batch statement sets on its window, as analytics describes them. */
const windowBounds: LangWatchQLCondition[] = [
  ["greaterOrEquals", "dashboard_context_period_start"] as const,
  ["less", "dashboard_context_period_end"] as const,
].map(([name, parameter]) => ({
  text: `${name}(OccurredAt, {${parameter}:DateTime64(3)})`,
  expression: {
    kind: "call",
    name,
    arguments: [
      { kind: "column", name: "OccurredAt" },
      { kind: "parameter", name: parameter, type: "DateTime64(3)" },
    ],
  },
}));

const analytics = createApiFixture<AnalyticsApi>({
  describeLangWatchQLStatement: async ({ sql }) => ({
    valid: true,
    view: /\bFROM\s+conversations\b/.test(sql) ? "conversations" : "traces",
    conditions: sql.includes("dashboard_context_period_start") ? windowBounds : [],
    selections: ["TraceId", "ConversationId", ...sql.matchAll(/\bAS\s+(\w+)/g)].map((found) => {
      const alias = typeof found === "string" ? null : found[1]!;
      return { text: alias ? `... AS ${alias}` : String(found), alias, appFunction: null };
    }),
    parameters: [],
    hasLimit: false,
  }),
});

/** One that is on, stops at 1 USD a day and checks 10% of traces: every raise is one step away. */
const running: MonitorWithEvaluator = {
  ...on,
  id: "monitor-running",
  slug: "running",
  sample: 0.1,
  dailyCapUsd: 1,
  parameters: {},
  query:
    "SELECT TraceId, Input AS input, Output AS output FROM traces WHERE Origin = 'application'",
};
const HELLO = { field: "input", rule: "contains", value: "hello" };
const RUNNING = `/api/monitors/${running.id}`;

/** The judge the saved evaluator names, which the online evaluation runs on. */
const judge = {
  evaluatorType: "langevals/llm_boolean",
  settings: { model: "openai/gpt-5-mini", prompt: "Is the customer angry? {{input}}" },
};

/** The same judge saved before its settings were nested, which only the recovery still reads. */
const TOP_LEVEL_JUDGE = { evaluatorType: "langevals/llm_boolean", model: "openai/gpt-5-mini" };

type ChangeCase = [what: string, body: Record<string, unknown>];
type RaiseCase = [...ChangeCase, change: string, cost: string | undefined];
type ConditionsCase = [what: string, kept: Record<string, unknown>[], change: string];

type Estimates = NonNullable<
  NonNullable<Parameters<typeof mountMonitorRest>[0]>["estimates"]
>["findCachedOnlineEvaluationCosts"];

/** Over evaluations that run a query, with the price an estimate left behind, if one did. */
function mountRunning({
  estimates = async () => [],
  seed = [running],
}: { estimates?: Estimates; seed?: MonitorWithEvaluator[] } = {}) {
  return mountMonitorRest({
    seed,
    onlineEvaluationsEditor: true,
    analytics,
    evaluatorConfigs: {
      "evaluator-1": judge,
      "evaluator-top-level": TOP_LEVEL_JUDGE,
      "evaluator-2": { ...judge, settings: { ...judge.settings, model: "openai/gpt-5.5" } },
    },
    estimates: { findCachedOnlineEvaluationCosts: estimates },
    key: { isLangy: true, confirmations },
  });
}

function mount(isLangy = true, onlineEvaluationsEditor = true) {
  return mountMonitorRest({
    seed: [off, on],
    onlineEvaluationsEditor,
    analytics,
    key: { isLangy, confirmations },
  });
}

/** Over the real evaluator module, whose templates a Turn on reads. */
function mountTemplates(isLangy = true) {
  const evaluators = evaluatorOverMemory({
    enabledFlags: ["release_online_evaluations_editor"],
  });
  const api = mountMonitorRest({
    onlineEvaluationsEditor: true,
    analytics,
    evaluatorApi: evaluators,
    modelProviders: createApiFixture<ModelProviderApi>({
      findResolvedDefault: async () => null,
      listForProjectWithServedModels: async () => [],
    }),
    key: { isLangy, confirmations },
  });
  return { api, evaluators };
}

const monitorsOf = (api: ReturnType<typeof mountMonitorRest>) =>
  api.repository.findAll({ projectId: TEST_PROJECT.id });

beforeEach(() => {
  cards = [];
  clicks = new Set();
});

describe("given a Langy key that creates an online evaluation", () => {
  /** @scenario "Creating an online evaluation waits for a click" */
  it("asks with its name and daily limit, and creates nothing", async () => {
    const api = mount();

    const response = await api.post("/api/monitors", { ...create, dailyCapUsd: 5 });

    expect(response.status).toBe(409);
    expect(await errorCodeOf(response)).toBe("langy_confirmation_required");
    expect(shown()).toEqual([
      {
        resource: "online evaluation",
        action: "create",
        name: "Angry customers",
        starts: { cost: "It stops at $5 a day." },
      },
    ]);
    expect(await monitorsOf(api)).toHaveLength(2);
  });

  /** @scenario "The card says when there is no daily limit" */
  it.each([[{}], [{ dailyCapUsd: null }]])("says so with no daily limit, %j", async (cap) => {
    await mount().post("/api/monitors", { ...create, ...cap });

    expect(shown()).toEqual([
      expect.objectContaining({ starts: { cost: "It has no daily limit." } }),
    ]);
  });

  /** @scenario "A click on Yes lets the same create run once" */
  it("creates it once after a Yes, and asks again for a second one", async () => {
    const api = mount();
    await api.post("/api/monitors", create);
    clickYes();

    const first = await api.post("/api/monitors", create);
    const second = await api.post("/api/monitors", create);

    expect([first.status, second.status]).toEqual([201, 409]);
    expect(await monitorsOf(api)).toHaveLength(3);
  });

  /** @scenario "A click does not cover a create that says something else" */
  it("asks again when the create has a higher daily limit", async () => {
    const api = mount();
    await api.post("/api/monitors", { ...create, dailyCapUsd: 5 });
    clickYes();

    const raised = await api.post("/api/monitors", { ...create, dailyCapUsd: 500 });

    expect(raised.status).toBe(409);
    expect(shown().at(-1)?.starts).toEqual({ cost: "It stops at $500 a day." });
    expect(await monitorsOf(api)).toHaveLength(2);
  });
});

describe("given a Langy key that creates one the save would refuse or not stop", () => {
  /** @scenario "The card promises no daily limit on a guardrail" */
  it("says there is no daily limit on a guardrail sent with one", async () => {
    await mount().post("/api/monitors", {
      ...create,
      executionMode: "AS_GUARDRAIL",
      dailyCapUsd: 5,
    });

    expect(shown()).toEqual([
      expect.objectContaining({ starts: { cost: "It has no daily limit." } }),
    ]);
  });

  /** @scenario "A save that would be refused shows no card" */
  it("refuses a create whose evaluator does not exist, with no card", async () => {
    const response = await mount().post("/api/monitors", { ...create, evaluatorId: "missing" });

    expect(await errorCodeOf(response)).toBe("evaluator_not_found");
    expect(cards).toEqual([]);
  });

  /** @scenario "A save that would be refused shows no card" */
  it("refuses a daily limit on a project without the new editor, with no card", async () => {
    const response = await mount(true, false).post("/api/monitors", { ...create, dailyCapUsd: 5 });

    expect(response.status).toBe(422);
    expect(cards).toEqual([]);
  });
});

describe("given a Langy key that turns templates on", () => {
  /** @scenario "One template is named in the singular" */
  it("asks to enable one template by itself", async () => {
    const { api } = mountTemplates();

    await api.post(APPLY, { templates: [{ templateId: "prompt-injection" }] });

    expect(shown()).toEqual([
      {
        resource: "template",
        action: "enable",
        name: "Prompt injection",
        starts: { cost: "It stops at $1 a day." },
      },
    ]);
  });

  /** @scenario "Turning templates on waits for one click for all of them" */
  it("asks once for all of them, and creates nothing before the Yes", async () => {
    const { api, evaluators } = mountTemplates();
    const body = {
      templates: [
        { templateId: "prompt-injection" },
        { templateId: "harmful-content" },
        { templateId: "confirmation-code-matches", span: "book_appointment" },
      ],
    };

    const refused = await api.post(APPLY, body);

    expect(refused.status).toBe(409);
    expect(shown()).toEqual([
      {
        resource: "templates",
        action: "enable",
        name: "Prompt injection, Harmful content, Confirmation code matches",
        starts: { cost: "Together they stop at $3 a day." },
      },
    ]);
    expect(await monitorsOf(api)).toEqual([]);
    expect(await evaluators.getAll({ projectId: TEST_PROJECT.id })).toEqual([]);

    clickYes();
    expect((await api.post(APPLY, body)).status).toBe(201);
    expect(await monitorsOf(api)).toHaveLength(3);
  });

  /** @scenario "Templates that cannot be turned on show no card" */
  it("refuses a template that lacks its span with no card", async () => {
    const { api } = mountTemplates();

    const response = await api.post(APPLY, {
      templates: [{ templateId: "confirmation-code-matches" }],
    });

    expect(await errorCodeOf(response)).toBe("monitor_template_needs_span");
    expect(cards).toEqual([]);
  });

  /** @scenario "Templates that cannot be turned on show no card" */
  it("refuses an LLM judge with no card when the project has no model provider", async () => {
    const { api } = mountTemplates();

    const response = await api.post(APPLY, { templates: [{ templateId: "false-success-claim" }] });

    expect(await errorCodeOf(response)).toBe("model_not_configured");
    expect(cards).toEqual([]);
  });
});

describe("given a Langy key that changes a saved online evaluation", () => {
  /** @scenario "Enabling an online evaluation waits for a click" */
  it.each([
    [
      "the toggle",
      (api: ReturnType<typeof mount>) =>
        api.post("/api/monitors/monitor-off/toggle", { enabled: true }),
    ],
    [
      "an update",
      (api: ReturnType<typeof mount>) => api.patch("/api/monitors/monitor-off", { enabled: true }),
    ],
  ])("asks before %s enables one that is off", async (_by, enable) => {
    const api = mount();

    const refused = await enable(api);

    expect(refused.status).toBe(409);
    expect(shown()).toEqual([
      {
        resource: "online evaluation",
        action: "enable",
        name: "Angry customers",
        starts: { recordId: "monitor-off", cost: "It stops at $5 a day." },
      },
    ]);
    const isOn = async () =>
      (await api.app.findById({ id: "monitor-off", projectId: TEST_PROJECT.id }))?.enabled;
    expect(await isOn()).toBe(false);

    clickYes();
    expect((await enable(api)).status).toBe(200);
    expect(await isOn()).toBe(true);
  });

  /** @scenario "A click to enable does not cover other changes sent with it" */
  it("asks again when the same update also removes the daily limit", async () => {
    const api = mount();
    await api.patch("/api/monitors/monitor-off", { enabled: true });
    clickYes();

    const wider = await api.patch("/api/monitors/monitor-off", {
      enabled: true,
      dailyCapUsd: null,
    });

    expect(wider.status).toBe(409);
    expect(shown().at(-1)?.starts).toEqual({
      recordId: "monitor-off",
      cost: "It has no daily limit.",
    });
  });

  /** @scenario "A click to enable does not cover a daily limit changed since" */
  it("asks again when the saved daily limit was raised after the Yes", async () => {
    const api = mount();
    await api.patch("/api/monitors/monitor-off", { enabled: true });
    clickYes();
    await api.patch("/api/monitors/monitor-off", { dailyCapUsd: 500 });

    const enabled = await api.patch("/api/monitors/monitor-off", { enabled: true });

    expect(enabled.status).toBe(409);
    expect(shown().at(-1)?.starts).toEqual({
      recordId: "monitor-off",
      cost: "It stops at $500 a day.",
    });
  });

  /** @scenario "A click to enable does not cover what was changed since" */
  it.each<ChangeCase>([
    ["share", { sample: 1 }],
    ["query", { query: running.query }],
    ["evaluator", { evaluatorId: "evaluator-2" }],
  ])("asks again when the saved %s was changed after the Yes", async (_what, change) => {
    const api = mountRunning({
      seed: [{ ...on, enabled: false, sample: 0.1, parameters: {} }],
    });
    const enable = () => api.patch(`/api/monitors/${on.id}`, { enabled: true });
    await enable();
    clickYes();
    expect((await api.patch(`/api/monitors/${on.id}`, change)).status).toBe(200);

    expect((await enable()).status).toBe(409);
    expect(cards).toHaveLength(2);
  });

  /** @scenario "A click to enable does not cover what was changed since" */
  it("asks again when the judge model it holds itself was changed after the Yes", async () => {
    const api = mount();
    const path = "/api/monitors/monitor-off";
    await api.patch(path, { enabled: true });
    clickYes();
    const changed = await api.patch(path, { parameters: { model: "openai/gpt-5.5" } });
    expect(changed.status).toBe(200);

    expect((await api.patch(path, { enabled: true })).status).toBe(409);
    expect(cards).toHaveLength(2);
  });

  /** @scenario "A click to enable does not cover what was changed since" */
  it("asks again when the evaluator itself was changed after the Yes", async () => {
    const settings = { model: "openai/gpt-5-mini" };
    const api = mountMonitorRest({
      seed: [off],
      onlineEvaluationsEditor: true,
      analytics,
      evaluatorConfigs: { "evaluator-1": { ...judge, settings } },
      key: { isLangy: true, confirmations },
    });
    const enable = () => api.patch("/api/monitors/monitor-off", { enabled: true });
    await enable();
    clickYes();
    settings.model = "openai/gpt-5.5";

    expect((await enable()).status).toBe(409);
    expect(cards).toHaveLength(2);
  });

  /** @scenario "The card promises no daily limit where the editor is off" */
  it("says there is no daily limit on a project without the new editor", async () => {
    await mount(true, false).post("/api/monitors/monitor-off/toggle", { enabled: true });

    expect(shown().at(-1)?.starts).toEqual({
      recordId: "monitor-off",
      cost: "It has no daily limit.",
    });
  });

  /** @scenario "The card promises no daily limit on a guardrail" */
  it("says there is no daily limit when it is enabled as a guardrail", async () => {
    await mount().patch("/api/monitors/monitor-off", {
      enabled: true,
      executionMode: "AS_GUARDRAIL",
    });

    expect(shown().at(-1)?.starts).toEqual({
      recordId: "monitor-off",
      cost: "It has no daily limit.",
    });
  });

  /** @scenario "A save that would be refused shows no card" */
  it("refuses an enable sent with a change that cannot be saved, with no card", async () => {
    const response = await mount().patch("/api/monitors/monitor-off", {
      enabled: true,
      schedule: { cron: "0 9 * * *", timezone: "UTC", windowDays: 1 },
    });

    expect(response.status).toBe(422);
    expect(cards).toEqual([]);
  });

  /** @scenario "A change that starts nothing asks for no click" */
  it("renames one that is off, raises its limit and enables one already on without asking", async () => {
    const api = mount();

    const renamed = await api.patch("/api/monitors/monitor-off", { name: "Upset customers" });
    const raised = await api.patch("/api/monitors/monitor-off", { dailyCapUsd: 500 });
    const patched = await api.patch("/api/monitors/monitor-on", { enabled: true });
    const toggled = await api.post("/api/monitors/monitor-on/toggle", { enabled: true });

    expect([renamed, raised, patched, toggled].map(({ status }) => status)).toEqual([
      200, 200, 200, 200,
    ]);
    expect(cards).toEqual([]);
  });

  /** @scenario "Switching one off still asks its own question" */
  it("asks to disable, with nothing said of a daily limit", async () => {
    await mount().patch("/api/monitors/monitor-on", { enabled: false });

    expect(shown()).toEqual([
      {
        resource: "online evaluation",
        action: "disable",
        name: "Angry customers",
        starts: undefined,
      },
    ]);
  });

  it("answers not found for one the project does not have, with no card", async () => {
    const response = await mount().post("/api/monitors/missing/toggle", { enabled: true });

    expect(response.status).toBe(404);
    expect(cards).toEqual([]);
  });
});

describe("given a Langy key that changes one that is on", () => {
  /** @scenario "Raising the cost of an online evaluation that is on waits for a click" */
  it.each<RaiseCase>([
    ["sets a higher limit", { dailyCapUsd: 5 }, "raise the daily limit from $1 to $5", undefined],
    ["removes the limit", { dailyCapUsd: null }, "remove the daily limit of $1", undefined],
    [
      "checks more traces",
      { sample: 0.5 },
      "raise the share of traces checked from 10% to 50%",
      "It stops at $1 a day.",
    ],
    [
      "picks another evaluator",
      { evaluatorId: "evaluator-2" },
      "change the evaluator",
      "It stops at $1 a day.",
    ],
    [
      "saves another query",
      { query: "SELECT TraceId, Input AS input, Output AS output FROM traces" },
      "change the query",
      "It stops at $1 a day.",
    ],
  ])("asks before it %s, and changes nothing", async (_what, body, change, cost) => {
    const api = mountRunning();

    const refused = await api.patch(RUNNING, body);

    expect(await errorCodeOf(refused)).toBe("langy_confirmation_required");
    expect(shown()).toEqual([
      {
        resource: "online evaluation",
        action: "change",
        name: "Angry customers",
        starts: { recordId: running.id, change, ...(cost ? { cost } : {}) },
      },
    ]);
    expect(await monitorsOf(api)).toEqual([expect.objectContaining(running)]);

    clickYes();
    expect((await api.patch(RUNNING, body)).status).toBe(200);
  });

  /** @scenario "Raising the cost of an online evaluation that is on waits for a click" */
  it("names both models when the judge model it holds itself changes", async () => {
    const api = mount();

    await api.patch("/api/monitors/monitor-on", { parameters: { model: "openai/gpt-5.5" } });

    expect(shown().at(-1)?.starts).toMatchObject({
      change: "change the judge model from openai/gpt-5-mini to openai/gpt-5.5",
    });
  });

  /** @scenario "Raising the cost of an online evaluation that is on waits for a click" */
  it("names a higher text limit and another embeddings model it holds itself", async () => {
    const parameters = {
      model: "openai/gpt-5-mini",
      embeddings_model: "a/small",
      max_tokens: 2048,
    };
    const api = mountRunning({ seed: [{ ...on, evaluatorId: null, evaluator: null, parameters }] });
    const path = `/api/monitors/${on.id}`;

    const lowered = await api.patch(path, { parameters: { ...parameters, max_tokens: 1024 } });
    expect(lowered.status).toBe(200);
    expect(cards).toEqual([]);

    const raised = await api.patch(path, {
      parameters: { ...parameters, embeddings_model: "a/large", max_tokens: 200_000 },
    });
    expect(raised.status).toBe(409);
    expect(shown()[0]?.starts).toMatchObject({
      change:
        "change the embeddings model from a/small to a/large and " +
        "raise the text limit of the judge from 1,024 to 200,000 tokens",
    });
  });

  /** @scenario "Raising the text limit of a check whose own default is lower waits for a click" */
  it("counts a text limit left out as the default of its check", async () => {
    const parameters = { model: "openai/gpt-5-mini" };
    const own = { evaluatorId: null, evaluator: null, checkType: "ragas/faithfulness" };
    const api = mountRunning({ seed: [{ ...on, ...own, parameters }] });
    const path = `/api/monitors/${on.id}`;
    const saveLimit = (max_tokens?: number) =>
      api.patch(path, { parameters: { ...parameters, max_tokens } });

    expect((await saveLimit(2048)).status).toBe(200);
    expect((await saveLimit()).status).toBe(200);
    expect(cards).toEqual([]);

    expect((await saveLimit(100_000)).status).toBe(409);
    expect(shown()[0]?.starts).toMatchObject({
      change: "raise the text limit of the judge from 2,048 to 100,000 tokens",
    });
  });

  /** @scenario "The settings recovery switch decides whose judge model a change is compared on" */
  it.each([
    { recoveryDisabled: true, code: "langy_confirmation_required", asked: 1 },
    { recoveryDisabled: false, code: "monitor_parameters_unused", asked: 0 },
  ])(
    "answers $code to another model of its own with the recovery off: $recoveryDisabled",
    async ({ recoveryDisabled, code, asked }) => {
      const evaluatorId = "evaluator-top-level";
      const evaluator = await new FakeMonitorEvaluators([evaluatorId], {
        [evaluatorId]: TOP_LEVEL_JUDGE,
      }).getById({ id: evaluatorId, projectId: on.projectId });
      const api = mountRunning({ seed: [{ ...on, evaluatorId, evaluator }] });
      api.recoverySwitch.recoveryDisabled = recoveryDisabled;

      const answer = await api.patch(`/api/monitors/${on.id}`, {
        parameters: { model: "openai/gpt-5.5" },
      });

      expect(await errorCodeOf(answer)).toBe(code);
      expect(cards).toHaveLength(asked);
    },
  );

  /** @scenario "A change that cannot cost more runs while the limit cannot be read" */
  it("renames one that is on while it cannot be read whether the limit holds", async () => {
    const api = mountRunning();
    api.recoverySwitch.unreadable = true;

    expect((await api.patch(RUNNING, { name: "Renamed" })).status).toBe(200);
    expect(cards).toEqual([]);
  });

  /** @scenario "A limit that cannot be read refuses the change" */
  it("refuses with no card when it cannot be read whether the limit holds", async () => {
    const api = mountRunning();
    api.recoverySwitch.unreadable = true;

    expect((await api.patch(RUNNING, { dailyCapUsd: 50 })).status).toBe(500);
    expect(cards).toEqual([]);
    api.recoverySwitch.unreadable = false;
    expect(await monitorsOf(api)).toEqual([expect.objectContaining({ dailyCapUsd: 1 })]);
  });

  /** @scenario "Raising the cost of an online evaluation that is on waits for a click" */
  it.each<ConditionsCase>([
    ["removes one condition", [HELLO], "change the conditions"],
    ["removes every condition", [], "remove the conditions"],
  ])("asks before it %s", async (_what, preconditions, change) => {
    const seed = [{ ...on, preconditions: [HELLO, { ...HELLO, value: "order" }] }];

    const refused = await mountRunning({ seed }).patch(`/api/monitors/${on.id}`, { preconditions });

    expect(refused.status).toBe(409);
    expect(shown().map(({ starts }) => starts)).toEqual([expect.objectContaining({ change })]);
  });

  /** @scenario "Raising the cost of an online evaluation that is on waits for a click" */
  it("asks before it runs as a guardrail", async () => {
    const api = mountRunning({ seed: [{ ...on, dailyCapUsd: null }] });

    const refused = await api.patch(`/api/monitors/${on.id}`, { executionMode: "AS_GUARDRAIL" });

    expect(refused.status).toBe(409);
    expect(shown()[0]?.starts).toMatchObject({ change: "change the run mode to guardrail" });
  });

  /** @scenario "A schedule that runs more often waits for a click" */
  it("asks before a batch runs hourly, with no price", async () => {
    const schedule = { cron: "0 0 * * *", timezone: "UTC" };
    const query = [running.query, ...monitorPeriodConditionsOf("trace")].join(" AND ");
    const api = mountRunning({
      seed: [{ ...running, level: "batch", query, schedule }],
      estimates: async () => [{ costPerDayUsd: 2, isAtLeast: false }],
    });

    const refused = await api.patch(RUNNING, { schedule: { ...schedule, cron: "0 * * * *" } });

    expect(refused.status).toBe(409);
    expect(shown()[0]?.starts).toEqual({
      recordId: running.id,
      change: "change the schedule to run more often",
      cost: "It stops at $1 a day.",
    });
  });

  /** @scenario "An end rule that ends conversations sooner or more often waits for a click" */
  it("asks before conversations end sooner, with no price", async () => {
    const endRule = { onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: 30 };
    const api = mountRunning({
      seed: [
        {
          ...running,
          level: "conversation",
          query: "SELECT ConversationId, Input AS input, Output AS output FROM conversations",
          endRule,
          threadIdleTimeout: 1800,
        },
      ],
      estimates: async () => [{ costPerDayUsd: 2, isAtLeast: false }],
    });

    const refused = await api.patch(RUNNING, { endRule: { ...endRule, quietMinutes: 5 } });

    expect(refused.status).toBe(409);
    expect(shown()[0]?.starts).toEqual({
      recordId: running.id,
      change: "judge conversations sooner or more often",
      cost: "It stops at $1 a day.",
    });
  });

  /** @scenario "Sending the judge more of the trace waits for a click" */
  it("asks before the judge reads one more field, and not before it reads one fewer", async () => {
    const mapping = { input: { source: "input" }, output: { source: "output" } };
    const api = mountRunning({
      seed: [{ ...running, query: null, mappings: { mapping, expansions: [] } }],
      estimates: async () => [{ costPerDayUsd: 2, isAtLeast: false }],
    });

    const removed = await api.patch(RUNNING, { mappings: { mapping: { input: mapping.input } } });
    expect(removed.status).toBe(200);
    expect(cards).toEqual([]);

    const refused = await api.patch(RUNNING, {
      mappings: { mapping: { input: mapping.input, spans: { source: "spans" } } },
    });
    expect(refused.status).toBe(409);
    expect(shown()[0]?.starts).toEqual({
      recordId: running.id,
      change: "send more of the trace to the judge",
      cost: "It stops at $1 a day.",
    });
  });

  /** @scenario "Lowering the cost of an online evaluation that is on asks for no click" */
  it("changes mappings that its query decides over without asking", () => {
    const matchPlan: MonitorWithEvaluator["matchPlan"] = {
      version: 2,
      mode: "streaming",
      conditions: [],
      end: null,
      reads: [],
      dependsOn: [],
      variables: [{ name: "input", appFunction: null, text: "Input", source: "trace_input" }],
    };
    const change = spendingChangesOf({
      monitor: { ...running, matchPlan },
      changes: { mappings: { mapping: { spans: { source: "spans" } }, expansions: [] } },
      recoveryDisabled: false,
    });

    expect(change).toEqual([]);
  });

  /** @scenario "One card names every change one update makes" */
  it("names a higher limit and another query on one card", async () => {
    await mountRunning().patch(RUNNING, {
      dailyCapUsd: 5,
      query: "SELECT TraceId, Input AS input, Output AS output FROM traces",
    });

    expect(shown()).toHaveLength(1);
    expect(shown()[0]?.starts).toEqual({
      recordId: running.id,
      change: "raise the daily limit from $1 to $5 and change the query",
    });
  });

  /** @scenario "Lowering the cost of an online evaluation that is on asks for no click" */
  it.each<ChangeCase>([
    ["lowers the limit", { dailyCapUsd: 0.5 }],
    ["checks fewer traces", { sample: 0.05 }],
    ["renames it", { name: "Upset customers" }],
    ["sets it to run only by hand", { executionMode: "MANUALLY" }],
    [
      "saves what it already has",
      { dailyCapUsd: 1, sample: 0.1, evaluatorId: "evaluator-1", query: running.query },
    ],
  ])("%s without asking", async (_what, body) => {
    expect((await mountRunning().patch(RUNNING, body)).status).toBe(200);
    expect(cards).toEqual([]);
  });

  /** @scenario "Lowering the cost of an online evaluation that is on asks for no click" */
  it("sets a first daily limit without asking", async () => {
    const api = mountRunning({ seed: [{ ...running, dailyCapUsd: null }] });

    expect((await api.patch(RUNNING, { dailyCapUsd: 100 })).status).toBe(200);
    expect(cards).toEqual([]);
  });

  /** @scenario "Moving an online evaluation from manual runs to live traffic waits for a click" */
  it("asks to enable one that only ran by hand", async () => {
    const api = mountRunning({ seed: [{ ...running, executionMode: "MANUALLY" }] });

    const refused = await api.patch(RUNNING, { executionMode: "ON_MESSAGE" });

    expect(refused.status).toBe(409);
    expect(shown()).toEqual([
      expect.objectContaining({
        action: "enable",
        starts: { recordId: running.id, cost: "It stops at $1 a day." },
      }),
    ]);
  });
});

describe("given an estimate of what an online evaluation costs", () => {
  const priced = {
    ...create,
    checkType: "langevals/llm_boolean",
    parameters: {},
    query: running.query,
    sample: 0.1,
    dailyCapUsd: 5,
  };

  /** Answers for one exact draft, and for the person the key acts for, as the estimate keeps it. */
  const quotedFor = (found: { costPerDayUsd: number; isAtLeast: boolean }): Estimates => {
    const quoted = {
      projectId: TEST_PROJECT.id,
      level: "trace",
      query: running.query,
      sample: 0.1,
      engine: { kind: "llm_judge", ...judge.settings },
    };
    return async (draft, by) =>
      by.askerId === "user-1" && JSON.stringify(draft) === JSON.stringify(quoted) ? [found] : [];
  };

  /** @scenario "The card shows what it costs a day when that was just estimated" */
  it.each([
    [{ costPerDayUsd: 2.4, isAtLeast: false }, "About $2.40 a day."],
    [{ costPerDayUsd: 2.4, isAtLeast: true }, "At least $2.40 a day."],
  ])("says so on a create, %j", async (found, estimate) => {
    await mountRunning({ estimates: quotedFor(found) }).post("/api/monitors", priced);

    expect(shown()[0]?.starts).toEqual({ estimate, cost: "It stops at $5 a day." });
  });

  /** @scenario "The card shows what it costs a day when that was just estimated" */
  it("says so when one saved with the same content is enabled", async () => {
    const api = mountRunning({
      estimates: quotedFor({ costPerDayUsd: 2.4, isAtLeast: false }),
      seed: [{ ...running, enabled: false }],
    });

    await api.post(`${RUNNING}/toggle`, { enabled: true });

    expect(shown()[0]?.starts).toMatchObject({ estimate: "About $2.40 a day." });
  });

  /** @scenario "The card shows no price that was estimated for something else" */
  it.each<ChangeCase>([
    ["query", { query: "SELECT TraceId, Input AS input, Output AS output FROM traces" }],
    ["share", { sample: 1 }],
    ["judge model", { evaluatorId: "evaluator-2" }],
  ])("shows the limit and no price for another %s", async (_part, other) => {
    await mountRunning({ estimates: quotedFor({ costPerDayUsd: 2.4, isAtLeast: false }) }).post(
      "/api/monitors",
      { ...priced, ...other },
    );

    expect(shown()[0]?.starts).toEqual({ cost: "It stops at $5 a day." });
  });

  /** @scenario "The card shows no price that was estimated for something else" */
  it("shows no price for one that kept conditions the estimate did not count", async () => {
    const preconditions = [{ field: "input", rule: "contains", value: "order" }] as const;
    const api = mountRunning({
      estimates: quotedFor({ costPerDayUsd: 2.4, isAtLeast: false }),
      seed: [{ ...running, enabled: false, preconditions: [...preconditions] }],
    });

    await api.post(`${RUNNING}/toggle`, { enabled: true });

    expect(shown()[0]?.starts).toEqual({ recordId: running.id, cost: "It stops at $1 a day." });
  });

  /** @scenario "The card shows what it costs a day when that was just estimated" */
  it("says so when the conditions it keeps were estimated too", async () => {
    const preconditions = [{ field: "input", rule: "contains", value: "order" }] as const;
    const api = mountRunning({
      estimates: async ({ preconditions: counted }) =>
        JSON.stringify(counted) === JSON.stringify(preconditions)
          ? [{ costPerDayUsd: 2.4, isAtLeast: false }]
          : [],
      seed: [{ ...running, enabled: false, preconditions: [...preconditions] }],
    });

    await api.post(`${RUNNING}/toggle`, { enabled: true });

    expect(shown()[0]?.starts).toMatchObject({ estimate: "About $2.40 a day." });
  });

  /** @scenario "The card shows no price that was estimated for something else" */
  it("shows no price when the enable also sends the judge more of the trace", async () => {
    const mapping = { input: { source: "input" } };
    const api = mountRunning({
      estimates: async () => [{ costPerDayUsd: 2.4, isAtLeast: false }],
      seed: [{ ...running, enabled: false, mappings: { mapping, expansions: [] } }],
    });

    await api.patch(RUNNING, {
      enabled: true,
      mappings: { mapping: { ...mapping, spans: { source: "spans" } } },
    });

    expect(shown()[0]?.starts).toEqual({ recordId: running.id, cost: "It stops at $1 a day." });
  });

  /** @scenario "The card shows no price when none is known" */
  it.each<[string, Estimates]>([
    ["nothing was estimated", async () => []],
    [
      "the price cannot be read",
      async () => {
        throw new Error("cache unreachable");
      },
    ],
  ])("shows the limit and no price when %s", async (_why, estimates) => {
    await mountRunning({ estimates }).post("/api/monitors", priced);

    expect(shown()[0]?.starts).toEqual({ cost: "It stops at $5 a day." });
  });

  /** @scenario "A click still counts when the price it showed is no longer known" */
  it("runs after a Yes on a card whose price has expired since", async () => {
    let quotes = [{ costPerDayUsd: 2.4, isAtLeast: false }];
    const api = mountRunning({ estimates: async () => quotes });
    await api.post("/api/monitors", priced);
    clickYes();
    quotes = [];

    expect((await api.post("/api/monitors", priced)).status).toBe(201);
  });
});

describe("given a person's own API key", () => {
  /** @scenario "Other keys switch things on without a click" */
  it("creates, turns templates on and enables without a card", async () => {
    const api = mount(false);
    const { api: templates } = mountTemplates(false);

    const created = await api.post("/api/monitors", create);
    const enabled = await api.patch("/api/monitors/monitor-off", { enabled: true });
    const applied = await templates.post(APPLY, {
      templates: [{ templateId: "prompt-injection" }],
    });

    expect([created.status, enabled.status, applied.status]).toEqual([201, 200, 201]);
    expect(cards).toEqual([]);
  });
});
