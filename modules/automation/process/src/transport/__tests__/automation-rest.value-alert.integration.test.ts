/** @vitest-environment node */
import type {
  AnalyticsApi,
  LangWatchQLCondition,
  LangWatchQLExpression,
} from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import { createPublicApiRig, type RigQuery } from "./automation-rest-redaction.fixture.ts";

const VALUE =
  "SELECT countIf(Passed = 0) / count() AS value, count() AS n FROM evaluations " +
  "WHERE EvaluatorId = 'monitor_1' AND EvaluatedAt >= {dashboard_context_period_start:DateTime64(3)}";
const ROWS = "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0";

const column = (name: string): LangWatchQLExpression => ({ kind: "column", name });
const isMonitor: LangWatchQLCondition = {
  text: "EvaluatorId = 'monitor_1'",
  expression: {
    kind: "call",
    name: "equals",
    arguments: [column("EvaluatorId"), { kind: "literal", value: "monitor_1" }],
  },
};
const inPeriod: LangWatchQLCondition = {
  text: "EvaluatedAt >= {dashboard_context_period_start:DateTime64(3)}",
  expression: {
    kind: "call",
    name: "greaterOrEquals",
    arguments: [
      column("EvaluatedAt"),
      { kind: "parameter", name: "dashboard_context_period_start", type: "DateTime64(3)" },
    ],
  },
};
const isFailing: LangWatchQLCondition = {
  text: "Passed = 0",
  expression: {
    kind: "call",
    name: "equals",
    arguments: [column("Passed"), { kind: "literal", value: 0 }],
  },
};

const describeStatement: AnalyticsApi["describeLangWatchQLStatement"] = async ({ sql }) => {
  if (sql === VALUE) {
    return {
      valid: true,
      view: "evaluations",
      conditions: [isMonitor, inPeriod],
      selections: [
        { text: "countIf(Passed = 0) / count() AS value", alias: "value", appFunction: null },
        { text: "count() AS n", alias: "n", appFunction: null },
      ],
      parameters: [{ name: "dashboard_context_period_start", type: "DateTime64(3)" }],
      hasLimit: false,
    };
  }
  if (sql === ROWS) {
    return {
      valid: true,
      view: "evaluations",
      conditions: [isMonitor, isFailing],
      selections: [{ text: "TraceId", alias: null, appFunction: null }],
      parameters: [],
      hasLimit: false,
    };
  }
  throw new Error(`no description for ${sql}`);
};

const ON: RigQuery = { flagOn: true, describe: describeStatement, monitorIds: [] };

const alert = {
  name: "Failure rate",
  action: "SEND_EMAIL",
  actionParams: { members: ["a@example.com"] },
  query: VALUE,
  valueAlert: { operator: "gt", threshold: 0.2, timePeriod: 60 },
} as const;

describe("Feature: an alert on a query's value written over the API", () => {
  describe("given release_online_evaluations_editor is on", () => {
    /** @scenario "Creating a value alert over the API stores the query, its value plan and the rule" */
    it("stores the ALERT kind, the value plan and the rule with its defaults", async () => {
      const rig = createPublicApiRig({ query: ON });

      const response = await rig.api.post("/api/triggers", alert);

      expect(response.status).toBe(201);
      const body = (await response.json()) as { id: string; kind: string; valueAlert: unknown };
      expect(body.kind).toBe("ALERT");
      expect(body.valueAlert).toEqual({
        operator: "gt",
        threshold: 0.2,
        timePeriod: 60,
        minResults: 20,
        cooldownMinutes: 60,
      });
      expect(rig.rows.get(body.id)).toMatchObject({
        triggerKind: "ALERT",
        notificationCadence: "immediate",
        matchPlan: { shape: "value", usesPeriod: true, value: { groupBy: [], counts: true } },
        actionParams: {
          members: ["a@example.com"],
          operator: "gt",
          threshold: 0.2,
          timePeriod: 60,
          minResults: 20,
          cooldownMinutes: 60,
        },
      });
    });

    /** @scenario "A value statement sent without a rule, or a rule sent with a rows statement, is refused" */
    it("refuses a value statement with no rule and a rule beside a rows statement", async () => {
      const rig = createPublicApiRig({ query: ON });
      const { valueAlert: _rule, ...noRule } = alert;

      const missing = await rig.api.post("/api/triggers", noRule);
      const misplaced = await rig.api.post("/api/triggers", { ...alert, query: ROWS });

      expect(missing.status).toBe(422);
      expect(await missing.json()).toMatchObject({
        code: "trigger_value_alert_rule_invalid",
        meta: { reason: "missing" },
      });
      expect(await misplaced.json()).toMatchObject({
        code: "trigger_value_alert_rule_invalid",
        meta: { reason: "not_a_value_query" },
      });
      expect(rig.rows.size).toBe(0);
    });

    /** @scenario "A value alert that would act on traces instead of notifying is refused" */
    it("refuses a value alert whose action adds to a dataset", async () => {
      const rig = createPublicApiRig({ query: ON });

      const response = await rig.api.post("/api/triggers", {
        ...alert,
        action: "ADD_TO_DATASET",
        actionParams: { datasetId: "dataset_1", datasetMapping: { mapping: {} } },
      });

      expect(await response.json()).toMatchObject({
        code: "trigger_value_alert_action_unsupported",
      });
      expect(rig.rows.size).toBe(0);
    });

    /** @scenario "A project holding 25 value alerts cannot save a 26th" */
    it("refuses a 26th value alert and still accepts an update of one of the 25", async () => {
      const rig = createPublicApiRig({ query: ON });
      for (let index = 0; index < 25; index++) {
        const saved = await rig.api.post("/api/triggers", alert);
        expect(saved.status).toBe(201);
      }

      const extra = await rig.api.post("/api/triggers", alert);
      expect(await extra.json()).toMatchObject({ code: "trigger_value_alert_limit" });

      const [first] = [...rig.rows.values()];
      const updated = await rig.api.patch(`/api/triggers/${first!.id}`, {
        query: VALUE,
        valueAlert: { operator: "gte", threshold: 0.3, timePeriod: 30, cooldownMinutes: 10 },
      });
      expect(updated.status).toBe(200);
      expect(rig.rows.get(first!.id)?.actionParams).toMatchObject({
        members: ["a@example.com"],
        operator: "gte",
        threshold: 0.3,
        timePeriod: 30,
        minResults: 20,
        cooldownMinutes: 10,
      });
    });

    /** @scenario "A graph alert's condition can be set to a value query but not to a rows query" */
    it("lets a graph alert take a value query, keeping its graph, and refuses a rows query", async () => {
      const rig = createPublicApiRig({ query: ON, graphIds: ["graph_1"] });
      const created = await rig.api.post("/api/triggers", {
        name: "Latency",
        action: "SEND_EMAIL",
        actionParams: { members: ["a@example.com"] },
        customGraphId: "graph_1",
        alertType: "WARNING",
        graphAlert: {
          threshold: 5,
          operator: "gt",
          timePeriod: 60,
          seriesName: "0/trace_id/cardinality",
        },
      });
      expect(created.status, await created.clone().text()).toBe(201);
      const { id } = (await created.json()) as { id: string };

      const toValue = await rig.api.patch(`/api/triggers/${id}`, { query: VALUE });
      expect(toValue.status).toBe(200);
      expect(rig.rows.get(id)).toMatchObject({
        customGraphId: "graph_1",
        query: VALUE,
        matchPlan: { shape: "value" },
        actionParams: { threshold: 5, operator: "gt", timePeriod: 60, minResults: 20 },
      });

      const toRows = await rig.api.patch(`/api/triggers/${id}`, { query: ROWS });
      expect(await toRows.json()).toMatchObject({
        code: "trigger_query_conflict",
        meta: { conflictsWith: "customGraphId" },
      });
      expect(rig.rows.get(id)?.query).toBe(VALUE);

      const redelivered = await rig.api.patch(`/api/triggers/${id}`, {
        actionParams: { members: ["b@example.com"] },
      });
      expect(redelivered.status).toBe(200);
      expect(rig.rows.get(id)?.actionParams).toMatchObject({
        members: ["b@example.com"],
        seriesName: "0/trace_id/cardinality",
        minResults: 20,
      });

      const cleared = await rig.api.patch(`/api/triggers/${id}`, { query: null });
      expect(cleared.status).toBe(200);
      expect(rig.rows.get(id)).toMatchObject({ customGraphId: "graph_1", query: null });
    });

    /** @scenario "An unrelated update of a value alert leaves its delivery and rule as stored" */
    it("writes no delivery or rule on a name-only update read before another save", async () => {
      const rig = createPublicApiRig({ query: ON });
      const created = await rig.api.post("/api/triggers", alert);
      const { id } = (await created.json()) as { id: string };
      const read = rig.rows.get(id)!;
      rig.rows.set(id, { ...read, actionParams: { ...read.actionParams, members: ["b@x.com"] } });
      const rows = rig.rows;
      const get = rows.get.bind(rows);
      let reads = 0;
      rows.get = (key) => (reads++ === 0 ? read : get(key));

      const renamed = await rig.api.patch(`/api/triggers/${id}`, { name: "Failure rate (EU)" });

      expect(renamed.status).toBe(200);
      expect(get(id)).toMatchObject({
        name: "Failure rate (EU)",
        actionParams: { members: ["b@x.com"], operator: "gt", threshold: 0.2 },
      });
    });

    /** @scenario "Clearing the only query of a value alert is refused" */
    it("refuses clearing the query of a value alert with no graph and keeps it", async () => {
      const rig = createPublicApiRig({ query: ON });
      const created = await rig.api.post("/api/triggers", alert);
      const { id } = (await created.json()) as { id: string };

      const cleared = await rig.api.patch(`/api/triggers/${id}`, { query: "" });

      expect(cleared.status).toBe(422);
      expect(await cleared.json()).toMatchObject({ code: "trigger_filters_required" });
      expect(rig.rows.get(id)).toMatchObject({ query: VALUE, matchPlan: { shape: "value" } });
    });

    /** @scenario "Clearing the only query of a value alert is refused" */
    it("refuses a null query or a stated filter in place of the query", async () => {
      const rig = createPublicApiRig({ query: ON });
      const created = await rig.api.post("/api/triggers", alert);
      const { id } = (await created.json()) as { id: string };

      for (const body of [{ query: null }, { filterQuery: "status:error" }]) {
        const refused = await rig.api.patch(`/api/triggers/${id}`, body);
        expect(refused.status).toBe(422);
        expect(await refused.json()).toMatchObject({ code: "trigger_filters_required" });
      }
      expect(rig.rows.get(id)).toMatchObject({ query: VALUE, filterQuery: null });
    });

    /** @scenario "A query whose shape would change the automation's kind is refused" */
    it("refuses a value query on an automation and a rows query on a value alert", async () => {
      const rig = createPublicApiRig({ query: ON });
      const value = await rig.api.post("/api/triggers", alert);
      const { id: valueId } = (await value.json()) as { id: string };
      const rows = await rig.api.post("/api/triggers", {
        name: "Failed evaluations",
        action: "SEND_EMAIL",
        actionParams: { members: ["a@example.com"] },
        query: ROWS,
      });
      expect(rows.status, await rows.clone().text()).toBe(201);
      const { id: rowsId } = (await rows.json()) as { id: string };

      const toRows = await rig.api.patch(`/api/triggers/${valueId}`, { query: ROWS });
      const toValue = await rig.api.patch(`/api/triggers/${rowsId}`, {
        query: VALUE,
        valueAlert: { operator: "gt", threshold: 0.2, timePeriod: 60 },
      });

      expect(await toRows.json()).toMatchObject({ code: "trigger_kind_immutable" });
      expect(await toValue.json()).toMatchObject({ code: "trigger_kind_immutable" });
      expect(rig.rows.get(valueId)).toMatchObject({ triggerKind: "ALERT", query: VALUE });
      expect(rig.rows.get(rowsId)).toMatchObject({ triggerKind: "AUTOMATION", query: ROWS });
    });

    /** @scenario "A graph rule sent to a graph alert holding a value query is refused" */
    it("refuses a graphAlert on a graph alert whose condition is a value query", async () => {
      const rig = createPublicApiRig({ query: ON, graphIds: ["graph_1"] });
      const created = await rig.api.post("/api/triggers", {
        name: "Latency",
        action: "SEND_EMAIL",
        actionParams: { members: ["a@example.com"] },
        customGraphId: "graph_1",
        alertType: "WARNING",
        graphAlert: { threshold: 5, operator: "gt", timePeriod: 60, seriesName: "0/a/b" },
      });
      const { id } = (await created.json()) as { id: string };
      await rig.api.patch(`/api/triggers/${id}`, { query: VALUE });

      const refused = await rig.api.patch(`/api/triggers/${id}`, {
        graphAlert: { threshold: 3, operator: "lt", timePeriod: 5, seriesName: "x" },
      });

      expect(refused.status).toBe(422);
      expect(await refused.json()).toMatchObject({
        code: "trigger_query_conflict",
        meta: { conflictsWith: "graphAlert" },
      });
      expect(rig.rows.get(id)?.actionParams).toMatchObject({ threshold: 5, operator: "gt" });
    });
  });
});
