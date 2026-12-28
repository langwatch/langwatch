/** @vitest-environment node */
import type {
  AnalyticsApi,
  LangWatchQLCondition,
  LangWatchQLExpression,
  LangWatchQLLiteral,
} from "@langwatch/analytics-contract";
import { TriggerAction } from "@langwatch/automation-contract";
import { describe, expect, it } from "vitest";

import {
  createPublicApiRig,
  triggerRow,
  type RigQuery,
} from "./automation-rest-redaction.fixture.ts";
import { TEST_CREDENTIAL } from "./automation-rest.harness.ts";

const column = (name: string): LangWatchQLExpression => ({ kind: "column", name });
const literal = (value: LangWatchQLLiteral): LangWatchQLExpression => ({ kind: "literal", value });
const call = (name: string, ...args: LangWatchQLExpression[]): LangWatchQLExpression => ({
  kind: "call",
  name,
  arguments: args,
});
const condition = (text: string, expression: LangWatchQLExpression): LangWatchQLCondition => ({
  text,
  expression,
});

const COST_OVER = "SELECT TraceId FROM traces WHERE TotalCost > 0.5";
const COST_OVER_ONE = "SELECT TraceId FROM traces WHERE TotalCost > 1";
const EVERY_TRACE = "SELECT TraceId FROM traces";
const FAILING_MONITOR_1 =
  "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0";
const TEXT_SEARCH =
  "SELECT TraceId FROM traces WHERE positionCaseInsensitive(CapturedOutput, 'refund') > 0";
const EVALUATION_ID_ONLY_SEARCH =
  "SELECT EvaluationId FROM evaluations WHERE positionCaseInsensitive(Details, 'refund') > 0";
const TRACE_ID_ONLY_RESULT_SEARCH =
  "SELECT TraceId FROM evaluations WHERE positionCaseInsensitive(Details, 'refund') > 0";
const UNREADABLE = "SELECT TraceId FORM traces";

const traceId: { text: string; alias: string | null; appFunction: string | null }[] = [
  { text: "TraceId", alias: null, appFunction: null },
];
type Description = Awaited<ReturnType<AnalyticsApi["describeLangWatchQLStatement"]>>;

const traces = (conditions: LangWatchQLCondition[]): Extract<Description, { valid: true }> => ({
  valid: true,
  view: "traces",
  conditions,
  selections: traceId,
  parameters: [],
  hasLimit: false,
});

/** Analytics' description of each statement these scenarios send, as its parser reads them. */
const DESCRIPTIONS: Record<string, Description> = {
  [COST_OVER]: traces([
    condition("TotalCost > 0.5", call("greater", column("TotalCost"), literal(0.5))),
  ]),
  [COST_OVER_ONE]: traces([
    condition("TotalCost > 1", call("greater", column("TotalCost"), literal(1))),
  ]),
  [EVERY_TRACE]: traces([]),
  [FAILING_MONITOR_1]: {
    valid: true,
    view: "evaluations",
    conditions: [
      condition(
        "EvaluatorId = 'monitor_1'",
        call("equals", column("EvaluatorId"), literal("monitor_1")),
      ),
      condition("Passed = 0", call("equals", column("Passed"), literal(0))),
    ],
    selections: traceId,
    parameters: [],
    hasLimit: false,
  },
  [EVALUATION_ID_ONLY_SEARCH]: {
    valid: true,
    view: "evaluations",
    conditions: [
      condition(
        "positionCaseInsensitive(Details, 'refund') > 0",
        call(
          "greater",
          call("positionCaseInsensitive", column("Details"), literal("refund")),
          literal(0),
        ),
      ),
    ],
    selections: [{ text: "EvaluationId", alias: null, appFunction: null }],
    parameters: [],
    hasLimit: false,
  },
  [TRACE_ID_ONLY_RESULT_SEARCH]: {
    valid: true,
    view: "evaluations",
    conditions: [
      condition(
        "positionCaseInsensitive(Details, 'refund') > 0",
        call(
          "greater",
          call("positionCaseInsensitive", column("Details"), literal("refund")),
          literal(0),
        ),
      ),
    ],
    selections: traceId,
    parameters: [],
    hasLimit: false,
  },
  [TEXT_SEARCH]: traces([
    condition(
      "positionCaseInsensitive(CapturedOutput, 'refund') > 0",
      call(
        "greater",
        call("positionCaseInsensitive", column("CapturedOutput"), literal("refund")),
        literal(0),
      ),
    ),
  ]),
  [UNREADABLE]: {
    valid: false,
    issues: [
      { code: "PARSE_FAILED", message: "Syntax error near 'FORM'.", at: { line: 1, column: 16 } },
    ],
  },
};

const describeStatement: AnalyticsApi["describeLangWatchQLStatement"] = async ({ sql }) => {
  const description = DESCRIPTIONS[sql];
  if (!description) throw new Error(`no description for ${sql}`);
  return description;
};

const ON: RigQuery = { flagOn: true, describe: describeStatement, monitorIds: ["monitor_1"] };

type Rig = ReturnType<typeof createPublicApiRig>;

/** Analytics hides cost from the key that asks, whatever the query. */
const COST_HIDDEN: RigQuery = {
  ...ON,
  describe: async (input) =>
    input.sql.includes("TotalCost")
      ? { valid: false, issues: [{ code: "GATED_COLUMN", message: "column TotalCost is hidden" }] }
      : describeStatement(input),
};

const costTrigger = (overrides: Partial<Parameters<typeof triggerRow>[0]>) =>
  triggerRow({
    id: "trigger_cost",
    action: TriggerAction.SEND_EMAIL,
    actionParams: { members: ["a@example.com"] },
    filters: {},
    query: COST_OVER,
    active: false,
    pausedReason: "runaway_volume",
    ...overrides,
  });

/** What the platform wrote for an old filter, which any key could already switch on. */
const ADOPTED_FILTER = {
  filterQuery: "cost:>0.5",
  queryMigration: {
    version: 1,
    status: "adopted",
    reason: null,
    field: null,
    checkedAt: 1,
    source: "",
  },
} as const;

const email = {
  name: "Costly traces",
  action: "SEND_EMAIL",
  actionParams: { members: ["a@example.com"] },
} as const;

describe("Feature: an automation written as one LangWatchQL statement over the API", () => {
  describe("given release_online_evaluations_editor is on", () => {
    describe("when an automation is created with a query over traces", () => {
      /** @scenario "Creating an automation over the API with a query stores the query and its plan" */
      it("stores the query, its plan and the AUTOMATION kind, and no filterQuery", async () => {
        const rig = createPublicApiRig({ query: ON });
        const response = await rig.api.post("/api/triggers", { ...email, query: COST_OVER });

        expect(response.status).toBe(201);
        const body = (await response.json()) as { id: string; query: string | null };
        expect(body.query).toBe(COST_OVER);
        const stored = rig.rows.get(body.id);
        expect(stored).toMatchObject({
          query: COST_OVER,
          filterQuery: null,
          filters: {},
          triggerKind: "AUTOMATION",
          monitorId: null,
        });
        expect(stored?.matchPlan).toMatchObject({
          subject: "traces",
          shape: "rows",
          traceFilter: "cost:>0.5",
          needsClickHouse: false,
        });
      });
    });

    describe("when the API key may not see cost", () => {
      /** @scenario "A query that reads cost is refused to an API key that may not see cost" */
      it("judges the query by that key, on a create and on an update", async () => {
        const askedFor: unknown[] = [];
        const rig = createPublicApiRig({
          query: {
            ...ON,
            describe: async (input) => {
              if (!input.sql.includes("TotalCost")) return describeStatement(input);
              askedFor.push(input.saver);
              return {
                valid: false,
                issues: [{ code: "GATED_COLUMN", message: "column TotalCost is hidden" }],
              };
            },
          },
        });

        const created = await rig.api.post("/api/triggers", { ...email, query: COST_OVER });
        const allowed = await rig.api.post("/api/triggers", { ...email, query: TEXT_SEARCH });
        const { id } = (await allowed.json()) as { id: string };
        const updated = await rig.api.patch(`/api/triggers/${id}`, { query: COST_OVER });

        expect(await created.json()).toMatchObject({ code: "trigger_query_invalid" });
        expect(await updated.json()).toMatchObject({ code: "trigger_query_invalid" });
        expect(rig.rows.get(id)?.query).toBe(TEXT_SEARCH);
        expect(askedFor).toEqual([
          { credential: TEST_CREDENTIAL },
          { credential: TEST_CREDENTIAL },
        ]);
      });

      /** @scenario "Switching on a query that reads cost is refused to whoever may not see cost" */
      it.each([
        ["an update", (rig: Rig) => rig.api.patch("/api/triggers/trigger_cost", { active: true })],
        ["the enable route", (rig: Rig) => rig.api.post("/api/triggers/trigger_cost/enable", {})],
      ])("refuses to switch the stored query on through %s", async (_route, switchOn) => {
        const rig = createPublicApiRig({ query: COST_HIDDEN, rows: [costTrigger({})] });

        const response = await switchOn(rig);

        expect(await response.json()).toMatchObject({ code: "trigger_query_invalid" });
        expect(rig.rows.get("trigger_cost")).toMatchObject({
          active: false,
          pausedReason: "runaway_volume",
        });
      });

      /** @scenario "A query that changes while its automation is switched on is not switched on unchecked" */
      it.each([
        ["an update", (rig: Rig) => rig.api.patch("/api/triggers/trigger_cost", { active: true })],
        ["the enable route", (rig: Rig) => rig.api.post("/api/triggers/trigger_cost/enable", {})],
      ])("refuses %s over a query saved since the check", async (_route, switchOn) => {
        const rig = createPublicApiRig({
          rows: [costTrigger({})],
          query: {
            ...ON,
            describe: async (input) => {
              rig.rows.set("trigger_cost", costTrigger({ query: COST_OVER_ONE }));
              return describeStatement(input);
            },
          },
        });

        const response = await switchOn(rig);

        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ code: "trigger_query_changed" });
        expect(rig.rows.get("trigger_cost")).toMatchObject({ active: false, query: COST_OVER_ONE });
      });

      /** @scenario "Switching on a query that reads cost is refused to whoever may not see cost" */
      it("lets the key edit an automation that is on, and switch on a migrated filter", async () => {
        const rig = createPublicApiRig({
          query: COST_HIDDEN,
          rows: [costTrigger({ active: true }), costTrigger({ id: "migrated", ...ADOPTED_FILTER })],
        });

        const renamed = await rig.api.patch("/api/triggers/trigger_cost", {
          name: "Costly",
          active: true,
        });
        const migrated = await rig.api.patch("/api/triggers/migrated", { active: true });

        expect(renamed.status).toBe(200);
        expect(migrated.status).toBe(200);
        expect(rig.rows.get("migrated")).toMatchObject({ active: true, query: COST_OVER });
      });
    });

    describe("when a follow-up action names its online evaluation", () => {
      /** @scenario "A follow-up action names its online evaluation in monitorId" */
      it("stores monitorId with the query reading that evaluation's results", async () => {
        const rig = createPublicApiRig({ query: ON });
        const response = await rig.api.post("/api/triggers", {
          ...email,
          query: FAILING_MONITOR_1,
          monitorId: "monitor_1",
        });

        expect(response.status).toBe(201);
        const body = (await response.json()) as { id: string; monitorId: string | null };
        expect(body.monitorId).toBe("monitor_1");
        expect(rig.rows.get(body.id)?.matchPlan).toMatchObject({ subject: "evaluations" });
      });

      /** @scenario "A follow-up action is unlinked from its online evaluation with monitorId null" */
      it("unlinks it with monitorId null alone, keeping its query and plan", async () => {
        const rig = createPublicApiRig({ query: ON });
        const created = await rig.api.post("/api/triggers", {
          ...email,
          query: FAILING_MONITOR_1,
          monitorId: "monitor_1",
        });
        const { id } = (await created.json()) as { id: string };
        const plan = rig.rows.get(id)?.matchPlan;

        const unlinked = await rig.api.patch(`/api/triggers/${id}`, { monitorId: null });

        expect(unlinked.status).toBe(200);
        expect(rig.rows.get(id)).toMatchObject({ monitorId: null, query: FAILING_MONITOR_1 });
        expect(rig.rows.get(id)?.matchPlan).toEqual(plan);
      });
    });

    describe("when the query is one the parser refuses", () => {
      /** @scenario "An unreadable query is refused with the parser's code" */
      it("refuses it with trigger_query_invalid", async () => {
        const rig = createPublicApiRig({ query: ON });
        const response = await rig.api.post("/api/triggers", { ...email, query: UNREADABLE });

        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({ code: "trigger_query_invalid" });
        expect(rig.rows.size).toBe(0);
      });
    });

    describe("when the query has a condition only ClickHouse can check", () => {
      /** @scenario "A query with a condition only ClickHouse can check is saved to run on the micro-batch" */
      it("saves it with a rows plan that needs ClickHouse", async () => {
        const rig = createPublicApiRig({ query: ON });
        const search = await rig.api.post("/api/triggers", { ...email, query: TEXT_SEARCH });

        expect(search.status).toBe(201);
        const [saved] = [...rig.rows.values()];
        expect(saved?.matchPlan).toMatchObject({ shape: "rows", needsClickHouse: true });
      });
    });

    describe("when a project already runs ten micro-batch triggers", () => {
      /** @scenario "An eleventh micro-batch trigger is refused on save" */
      it("refuses another with trigger_microbatch_limit and still accepts an update of one", async () => {
        const rig = createPublicApiRig({ query: ON });
        for (let index = 0; index < 10; index++) {
          const saved = await rig.api.post("/api/triggers", { ...email, query: TEXT_SEARCH });
          expect(saved.status).toBe(201);
        }

        const eleventh = await rig.api.post("/api/triggers", { ...email, query: TEXT_SEARCH });
        expect(await eleventh.json()).toMatchObject({ code: "trigger_microbatch_limit" });

        const [first] = [...rig.rows.values()];
        const updated = await rig.api.patch(`/api/triggers/${first!.id}`, {
          query: TEXT_SEARCH,
        });
        expect(updated.status).toBe(200);
      });
    });

    describe("when a micro-batch query does not select TraceId", () => {
      /** @scenario "A micro-batch query that does not select TraceId is refused" */
      it("refuses it with trigger_query_unsupported and the reason trace_id", async () => {
        const rig = createPublicApiRig({ query: ON });
        const response = await rig.api.post("/api/triggers", {
          ...email,
          query: EVALUATION_ID_ONLY_SEARCH,
        });

        expect(await response.json()).toMatchObject({
          code: "trigger_query_unsupported",
          meta: { reason: "trace_id" },
        });
        expect(rig.rows.size).toBe(0);
      });

      /** @scenario "A micro-batch query over evaluations that does not select EvaluationId is refused" */
      it("refuses one over evaluations without EvaluationId with the reason evaluation_id", async () => {
        const rig = createPublicApiRig({ query: ON });
        const response = await rig.api.post("/api/triggers", {
          ...email,
          query: TRACE_ID_ONLY_RESULT_SEARCH,
        });

        expect(await response.json()).toMatchObject({
          code: "trigger_query_unsupported",
          meta: { reason: "evaluation_id" },
        });
        expect(rig.rows.size).toBe(0);
      });
    });

    describe("when the query travels with a filterQuery", () => {
      /** @scenario "A query sent with filterQuery is refused" */
      it("refuses it with trigger_query_conflict", async () => {
        const rig = createPublicApiRig({ query: ON });
        const response = await rig.api.post("/api/triggers", {
          ...email,
          query: COST_OVER,
          filterQuery: 'status:"error"',
        });

        expect(await response.json()).toMatchObject({ code: "trigger_query_conflict" });
        expect(rig.rows.size).toBe(0);
      });
    });

    describe("when the query reads every trace", () => {
      /** @scenario "A query over traces with no condition is refused as matching every trace" */
      it("refuses it with trigger_filters_required", async () => {
        const rig = createPublicApiRig({ query: ON });
        const response = await rig.api.post("/api/triggers", { ...email, query: EVERY_TRACE });

        expect(await response.json()).toMatchObject({ code: "trigger_filters_required" });
      });
    });

    describe("when monitorId names no evaluation, or the query reads another one", () => {
      /** @scenario "A monitorId that names no evaluation, or a query that does not read it, is refused" */
      it("refuses them with trigger_monitor_not_found and trigger_monitor_mismatch", async () => {
        const rig = createPublicApiRig({ query: { ...ON, monitorIds: [] } });
        const missing = await rig.api.post("/api/triggers", {
          ...email,
          query: FAILING_MONITOR_1,
          monitorId: "monitor_1",
        });
        const other = await rig.api.post("/api/triggers", {
          ...email,
          query: FAILING_MONITOR_1,
          monitorId: "monitor_2",
        });
        const overTraces = await rig.api.post("/api/triggers", {
          ...email,
          query: COST_OVER,
          monitorId: "monitor_1",
        });

        expect(await missing.json()).toMatchObject({ code: "trigger_monitor_not_found" });
        expect(await other.json()).toMatchObject({ code: "trigger_monitor_mismatch" });
        expect(await overTraces.json()).toMatchObject({ code: "trigger_monitor_mismatch" });
        expect(rig.rows.size).toBe(0);
      });
    });

    describe("when automations are updated", () => {
      /** @scenario "An update replaces the query and its plan, and filterQuery is still accepted" */
      it("replans a new query, and keeps a filterQuery-only update working as before", async () => {
        const withQuery = triggerRow({
          id: "trigger_query",
          action: TriggerAction.SEND_EMAIL,
          actionParams: { members: ["a@example.com"] },
          filters: {},
        });
        const withFilter = triggerRow({
          id: "trigger_filter",
          action: TriggerAction.SEND_EMAIL,
          actionParams: { members: ["a@example.com"] },
        });
        const rig = createPublicApiRig({ query: ON, rows: [withFilter] });
        const created = await rig.api.post("/api/triggers", {
          ...email,
          id: withQuery.id,
          query: COST_OVER,
        });
        const createdId = ((await created.json()) as { id: string }).id;

        const replanned = await rig.api.patch(`/api/triggers/${createdId}`, {
          query: COST_OVER_ONE,
        });
        const filtered = await rig.api.patch("/api/triggers/trigger_filter", {
          filterQuery: 'status:"error"',
        });

        expect(replanned.status).toBe(200);
        expect(rig.rows.get(createdId)).toMatchObject({
          query: COST_OVER_ONE,
          matchPlan: { traceFilter: "cost:>1" },
        });
        expect(filtered.status).toBe(200);
        expect(rig.rows.get("trigger_filter")).toMatchObject({
          filterQuery: 'status:"error"',
          query: null,
        });
      });
    });
  });

  describe("given release_online_evaluations_editor is off", () => {
    describe("when an automation is created with a query", () => {
      /** @scenario "A query is refused while the flag is off" */
      it("refuses it with trigger_query_unavailable and stores nothing", async () => {
        const rig = createPublicApiRig({ query: { ...ON, flagOn: false } });
        const response = await rig.api.post("/api/triggers", { ...email, query: COST_OVER });

        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({ code: "trigger_query_unavailable" });
        expect(rig.rows.size).toBe(0);
      });
    });
  });
});
