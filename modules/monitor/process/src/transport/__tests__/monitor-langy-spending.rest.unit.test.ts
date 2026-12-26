/**
 * @vitest-environment node
 * What `/api/monitors` asks a Langy key before it switches an online evaluation on.
 * @see specs/langy/langy-spending-confirmation.feature
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { ConfirmationRequiredError } from "@langwatch/api";
import type { RestConfirmationGate } from "@langwatch/api/rest";
import { evaluatorOverMemory } from "@langwatch/evaluator-process/testing";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { beforeEach, describe, expect, it } from "vitest";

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

const analytics = createApiFixture<AnalyticsApi>({
  describeLangWatchQLStatement: async ({ sql }) => ({
    valid: true,
    view: /\bFROM\s+conversations\b/.test(sql) ? "conversations" : "traces",
    conditions: [],
    selections: ["TraceId", "ConversationId", ...sql.matchAll(/\bAS\s+(\w+)/g)].map((found) => {
      const alias = typeof found === "string" ? null : found[1]!;
      return { text: alias ? `... AS ${alias}` : String(found), alias, appFunction: null };
    }),
    parameters: [],
    hasLimit: false,
  }),
});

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
        resource: "monitor",
        action: "create",
        name: "Angry customers",
        starts: { cost: "It stops at USD 5 a day." },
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
    expect(shown().at(-1)?.starts).toEqual({ cost: "It stops at USD 500 a day." });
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
        starts: { cost: "It stops at USD 1 a day." },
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
        starts: { cost: "Together they stop at USD 3 a day." },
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
        resource: "monitor",
        action: "enable",
        name: "Angry customers",
        starts: { recordId: "monitor-off", cost: "It stops at USD 5 a day." },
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
      cost: "It stops at USD 500 a day.",
    });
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
  it("renames one that is off and enables one already on without asking", async () => {
    const api = mount();

    const renamed = await api.patch("/api/monitors/monitor-off", { name: "Upset customers" });
    const patched = await api.patch("/api/monitors/monitor-on", { enabled: true });
    const toggled = await api.post("/api/monitors/monitor-on/toggle", { enabled: true });

    expect([renamed.status, patched.status, toggled.status]).toEqual([200, 200, 200]);
    expect(cards).toEqual([]);
  });

  /** @scenario "Switching one off still asks its own question" */
  it("asks to disable, with nothing said of a daily limit", async () => {
    await mount().patch("/api/monitors/monitor-on", { enabled: false });

    expect(shown()).toEqual([
      { resource: "monitor", action: "disable", name: "Angry customers", starts: undefined },
    ]);
  });

  it("answers not found for one the project does not have, with no card", async () => {
    const response = await mount().post("/api/monitors/missing/toggle", { enabled: true });

    expect(response.status).toBe(404);
    expect(cards).toEqual([]);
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
