/**
 * @vitest-environment node
 * Specs: modules/automation/specs/trigger-dataset-rows.feature,
 * modules/automation/specs/trigger-add-label.feature
 */
import type {
  AnalyticsApi,
  LangWatchQLCondition,
  LangWatchQLExpression,
} from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import {
  createPublicApiRig,
  type RigQuery,
  triggerRow,
} from "./automation-rest-redaction.fixture.ts";

const VALUE =
  "SELECT countIf(Passed = 0) / count() AS value, count() AS n FROM evaluations " +
  "WHERE EvaluatorId = 'monitor_1' AND EvaluatedAt >= {dashboard_context_period_start:DateTime64(3)}";
const ROWS = "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0";
const ANY_FAILING = "SELECT TraceId FROM evaluations WHERE Passed = 0";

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
  if (sql === ANY_FAILING) {
    return {
      valid: true,
      view: "evaluations",
      conditions: [isFailing],
      selections: [{ text: "TraceId", alias: null, appFunction: null }],
      parameters: [],
      hasLimit: false,
    };
  }
  throw new Error(`no description for ${sql}`);
};

const ON: RigQuery = { flagOn: true, describe: describeStatement, monitorIds: [] };

describe("Feature: dataset rows and labels from a query, written over the API", () => {
  describe("given release_online_evaluations_editor is on", () => {
    /** @scenario "The REST door refuses a dataset trigger with neither a mapping nor a rows query" */
    it("refuses a dataset automation with no mapping and no query", async () => {
      const rig = createPublicApiRig({ query: ON });

      const response = await rig.api.post("/api/triggers", {
        name: "Collect failures",
        action: "ADD_TO_DATASET",
        actionParams: { datasetId: "dataset_1" },
      });

      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        code: "automation_dataset_row_source_missing",
      });
      expect(rig.rows.size).toBe(0);
    });

    /** @scenario "The REST door accepts a dataset trigger on a rows query with no mapping and a sample rate" */
    it("creates a dataset automation on a rows query with a sample rate and no mapping", async () => {
      const rig = createPublicApiRig({ query: ON });

      const response = await rig.api.post("/api/triggers", {
        name: "Collect failures",
        action: "ADD_TO_DATASET",
        actionParams: { datasetId: "dataset_1", sampleRate: 0.1 },
        query: ROWS,
      });

      expect(response.status, await response.clone().text()).toBe(201);
      const body = (await response.json()) as { id: string; actionParams: Record<string, unknown> };
      expect(body.actionParams).toMatchObject({ datasetId: "dataset_1", sampleRate: 0.1 });
      expect(body.actionParams).not.toHaveProperty("datasetMapping");
      expect(rig.rows.get(body.id)?.actionParams).toEqual({
        datasetId: "dataset_1",
        sampleRate: 0.1,
      });
    });

    /** @scenario "The REST door creates an ADD_LABEL trigger on a rows query" */
    it("creates an ADD_LABEL automation on a rows query", async () => {
      const rig = createPublicApiRig({ query: ON });

      const response = await rig.api.post("/api/triggers", {
        name: "Flag failures",
        action: "ADD_LABEL",
        actionParams: { label: "needs-review" },
        query: ROWS,
      });

      expect(response.status, await response.clone().text()).toBe(201);
      const body = (await response.json()) as {
        id: string;
        action: string;
        actionParams: Record<string, unknown>;
      };
      expect(body.action).toBe("ADD_LABEL");
      expect(body.actionParams).toMatchObject({ label: "needs-review" });
      expect(rig.rows.get(body.id)).toMatchObject({
        action: "ADD_LABEL",
        actionParams: { label: "needs-review", removeOnPass: true },
      });
    });

    /** @scenario "The REST door refuses a label on a value query" */
    it("refuses an ADD_LABEL automation on a value query", async () => {
      const rig = createPublicApiRig({ query: ON });

      const response = await rig.api.post("/api/triggers", {
        name: "Flag failures",
        action: "ADD_LABEL",
        actionParams: { label: "needs-review" },
        query: VALUE,
        valueAlert: { operator: "gt", threshold: 0.2, timePeriod: 60 },
      });

      expect(await response.json()).toMatchObject({
        code: "trigger_value_alert_action_unsupported",
      });
      expect(rig.rows.size).toBe(0);
    });

    /** @scenario "The REST door refuses an update that leaves a dataset trigger with no row source" */
    it("refuses a PATCH that drops the mapping or clears the rows query", async () => {
      const mapping = { mapping: { input: { source: "input" } }, expansions: [] };
      const rig = createPublicApiRig({
        query: ON,
        rows: [
          triggerRow({
            id: "trigger_mapped",
            action: "ADD_TO_DATASET",
            actionParams: { datasetId: "dataset_1", datasetMapping: mapping },
          }),
        ],
      });
      const created = await rig.api.post("/api/triggers", {
        name: "Collect failures",
        action: "ADD_TO_DATASET",
        actionParams: { datasetId: "dataset_1" },
        query: ROWS,
      });
      const { id } = (await created.json()) as { id: string };

      const dropped = await rig.api.patch("/api/triggers/trigger_mapped", {
        actionParams: { datasetId: "dataset_1" },
      });
      const cleared = await rig.api.patch(`/api/triggers/${id}`, {
        query: null,
        filterQuery: "error:true",
      });

      for (const response of [dropped, cleared]) {
        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({
          code: "automation_dataset_row_source_missing",
        });
      }
      expect(rig.rows.get("trigger_mapped")?.actionParams).toMatchObject({
        datasetMapping: mapping,
      });
      expect(rig.rows.get(id)?.query).toBe(ROWS);
    });

    /** @scenario "The REST door refuses a label automation without a query" */
    it("refuses an ADD_LABEL automation on old filters and a PATCH that clears its query", async () => {
      const rig = createPublicApiRig({ query: ON });
      const label = { action: "ADD_LABEL", actionParams: { label: "needs-review" } };

      const onFilters = await rig.api.post("/api/triggers", {
        name: "Flag errors",
        ...label,
        filters: { "traces.error": ["true"] },
      });
      const created = await rig.api.post("/api/triggers", {
        name: "Flag failures",
        ...label,
        query: ROWS,
      });
      const { id } = (await created.json()) as { id: string };
      const cleared = await rig.api.patch(`/api/triggers/${id}`, {
        query: null,
        filterQuery: "error:true",
      });

      for (const response of [onFilters, cleared]) {
        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({ code: "automation_label_query_required" });
      }
      expect(rig.rows.get(id)?.query).toBe(ROWS);
    });

    /** @scenario "The REST door refuses a label removed on a pass whose query names no evaluation" */
    it("refuses a create or a PATCH whose query names no evaluation, unless removal is off", async () => {
      const rig = createPublicApiRig({ query: ON });
      const label = { action: "ADD_LABEL", actionParams: { label: "needs-review" } };

      const created = await rig.api.post("/api/triggers", {
        name: "Flag any failure",
        ...label,
        query: ANY_FAILING,
      });
      const kept = await rig.api.post("/api/triggers", {
        name: "Flag failures",
        ...label,
        query: ROWS,
      });
      const { id } = (await kept.json()) as { id: string };
      const patched = await rig.api.patch(`/api/triggers/${id}`, { query: ANY_FAILING });
      const removalOff = await rig.api.post("/api/triggers", {
        name: "Flag any failure for good",
        action: "ADD_LABEL",
        actionParams: { label: "needs-review", removeOnPass: false },
        query: ANY_FAILING,
      });

      for (const response of [created, patched]) {
        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({
          code: "automation_label_query_required",
          meta: { reason: "no_evaluator" },
        });
      }
      expect(removalOff.status, await removalOff.clone().text()).toBe(201);
      expect(rig.rows.get(id)?.query).toBe(ROWS);
    });
  });
});
