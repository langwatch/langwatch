/**
 * @vitest-environment node
 * Spec: modules/automation/specs/trigger-query-migration.feature (translate on write). The
 * decision itself is proven in services/__tests__/trigger-query-migration.service.unit.test.ts.
 */
import {
  TriggerAction,
  triggerConditionSource,
  type TriggerQueryMigration,
} from "@langwatch/automation-contract";
import { describe, expect, it } from "vitest";

import { tracesRowsPlan } from "../../__tests__/testing.ts";
import type { TriggerQueryMigrationService } from "../../services/trigger-query-migration.service.ts";
import { createPublicApiRig, triggerRow } from "./automation-rest-redaction.fixture.ts";

const decision = (
  filterQuery: string | null,
  status: TriggerQueryMigration["status"],
  reason: TriggerQueryMigration["reason"] = null,
): TriggerQueryMigration => ({
  version: 1,
  status,
  reason,
  field: null,
  checkedAt: 1,
  source: triggerConditionSource({ filterQuery, filters: {} }),
});

const statementFor = (bound: string) => `SELECT TraceId FROM traces WHERE TotalCost > ${bound}`;

/** Cost bounds prove equal; anything reading spans does not. */
const migration: Pick<TriggerQueryMigrationService, "decide"> = {
  decide: async ({ condition }) => {
    const bound = /^cost:>([\d.]+)$/.exec(condition.filterQuery ?? "")?.[1];
    if (bound === undefined) {
      return {
        query: null,
        matchPlan: null,
        queryMigration: decision(condition.filterQuery, "not_adopted", "span_fields"),
      };
    }
    return {
      query: statementFor(bound),
      matchPlan: tracesRowsPlan(`cost:>${bound}`),
      queryMigration: decision(condition.filterQuery, "adopted"),
    };
  },
};

const email = {
  name: "Costly traces",
  action: "SEND_EMAIL",
  actionParams: { members: ["a@example.com"] },
} as const;

const migratedRow = () =>
  triggerRow({
    id: "trigger_migrated",
    action: TriggerAction.SEND_EMAIL,
    filters: {},
    filterQuery: "cost:>0.5",
    query: statementFor("0.5"),
    matchPlan: tracesRowsPlan("cost:>0.5"),
    queryMigration: decision("cost:>0.5", "adopted"),
  });

const createdRow = async (rig: ReturnType<typeof createPublicApiRig>, filterQuery: string) => {
  const response = await rig.api.post("/api/triggers", { ...email, filterQuery });
  expect(response.status).toBe(201);
  return rig.rows.get(((await response.json()) as { id: string }).id);
};

describe("Feature: a filter saved over the API also gets the statement it proves equal to", () => {
  describe("given the trigger query flag is on", () => {
    /** @scenario "Saving a filter under the flag also stores the statement it proves equal to" */
    it("stores the filter query, the proven statement, its plan and an adopted decision", async () => {
      const rig = createPublicApiRig({ query: { flagOn: true, migration } });

      const stored = await createdRow(rig, "cost:>0.5");

      expect(stored).toMatchObject({
        filterQuery: "cost:>0.5",
        query: statementFor("0.5"),
        matchPlan: { traceFilter: "cost:>0.5" },
        queryMigration: { status: "adopted" },
      });
    });

    /** @scenario "Saving a filter under the flag that does not prove equal keeps the old path" */
    it("stores the filter query alone with a decision kept back for span_fields", async () => {
      const rig = createPublicApiRig({ query: { flagOn: true, migration } });

      const stored = await createdRow(rig, "span.name:retrieve");

      expect(stored).toMatchObject({
        filterQuery: "span.name:retrieve",
        query: null,
        matchPlan: null,
        queryMigration: { status: "not_adopted", reason: "span_fields" },
      });
    });

    /** @scenario "Changing the filter of a migrated automation derives its statement again" */
    it("re-derives the statement and the decision from the new filter query", async () => {
      const rig = createPublicApiRig({ rows: [migratedRow()], query: { flagOn: true, migration } });

      const response = await rig.api.patch("/api/triggers/trigger_migrated", {
        filterQuery: "cost:>1",
      });

      expect(response.status).toBe(200);
      expect(rig.rows.get("trigger_migrated")).toMatchObject({
        filterQuery: "cost:>1",
        query: statementFor("1"),
        matchPlan: { traceFilter: "cost:>1" },
        queryMigration: { status: "adopted", source: decision("cost:>1", "adopted").source },
      });
    });
  });

  describe("given the trigger query flag is off", () => {
    /** @scenario "Saving a filter with the flag off keeps today's columns" */
    it("stores the filter query with no statement and no decision", async () => {
      const rig = createPublicApiRig({ query: { flagOn: false, migration } });

      const stored = await createdRow(rig, "cost:>0.5");

      expect(stored).toMatchObject({
        filterQuery: "cost:>0.5",
        query: null,
        matchPlan: null,
        queryMigration: null,
      });
    });

    /** @scenario "Changing the filter of a migrated automation with the flag off clears its statement" */
    it("clears the statement, the plan and the decision", async () => {
      const rig = createPublicApiRig({
        rows: [migratedRow()],
        query: { flagOn: false, migration },
      });

      const response = await rig.api.patch("/api/triggers/trigger_migrated", {
        filterQuery: "cost:>1",
      });

      expect(response.status).toBe(200);
      expect(rig.rows.get("trigger_migrated")).toMatchObject({
        filterQuery: "cost:>1",
        query: null,
        matchPlan: null,
        queryMigration: null,
      });
    });

    it("lets a migrated automation clear its filter only as one with no condition", async () => {
      const rig = createPublicApiRig({
        rows: [migratedRow()],
        query: { flagOn: false, migration },
      });

      const response = await rig.api.patch("/api/triggers/trigger_migrated", { filterQuery: "" });

      expect(response.status).toBe(422);
      expect(((await response.json()) as { code: string }).code).toBe("trigger_filters_required");
    });
  });
});
