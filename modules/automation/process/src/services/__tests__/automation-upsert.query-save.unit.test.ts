/**
 * @vitest-environment node
 * The drawer's save with a query: planned through the public API's planner, refused before
 * anything is written, and leaving the save without a query as it was.
 * @see specs/follow-up-actions.feature
 */
import type { AutomationApiUpsertInput } from "@langwatch/automation-contract";
import { describe, expect, it, vi } from "vitest";

import { failingResultsPlan, valueRatePlan } from "../../__tests__/testing.ts";
import {
  followUpRig,
  PASS_RATE_RULE,
  PROJECT,
  rowsQuery,
  valueQuery,
} from "./fixtures/follow-up-actions.fixture.ts";

const AUTHOR = { id: "user-1" };

function draft(overrides: Partial<AutomationApiUpsertInput> = {}): AutomationApiUpsertInput {
  return {
    projectId: PROJECT,
    name: "Failing results",
    action: "SEND_EMAIL",
    filters: {},
    actionParams: { members: ["a@example.com"] },
    templates: {},
    ...overrides,
  };
}

async function refusal(promise: Promise<unknown>): Promise<{ code?: string; meta?: unknown }> {
  try {
    await promise;
  } catch (error) {
    return error as { code?: string; meta?: unknown };
  }
  throw new Error("the save was not refused");
}

describe("Feature: the drawer's save accepts a query", () => {
  describe("given release_online_evaluations_editor is on", () => {
    /** @scenario "Saving an automation with a rows query stores the plan and no filters" */
    it("stores the query, the rows plan and the monitor, with no filters", async () => {
      const rig = followUpRig();

      const saved = await rig.authoring.save({
        input: draft({ query: rowsQuery("mon-1"), monitorId: "mon-1" }),
        author: AUTHOR,
      });

      const row = await rig.triggers.findById({ projectId: PROJECT, triggerId: saved.id });
      expect(row).toMatchObject({
        query: rowsQuery("mon-1"),
        monitorId: "mon-1",
        triggerKind: "AUTOMATION",
        filters: {},
        filterQuery: null,
        matchPlan: { subject: "evaluations", shape: "rows" },
      });
    });

    /** @scenario "Saving a value query stores the rule beside the delivery and pins the cadence" */
    it("stores an ALERT that sends at once with the rule and its defaults", async () => {
      const rig = followUpRig();

      const saved = await rig.authoring.save({
        input: draft({
          query: valueQuery("mon-1"),
          monitorId: "mon-1",
          valueAlert: { ...PASS_RATE_RULE, minResults: 20, cooldownMinutes: 60 },
          notificationCadence: "hourly_digest",
        }),
        author: AUTHOR,
      });

      expect(saved).toMatchObject({
        triggerKind: "ALERT",
        notificationCadence: "immediate",
        matchPlan: { shape: "value", usesPeriod: true },
        actionParams: {
          members: ["a@example.com"],
          operator: "lt",
          threshold: 0.9,
          timePeriod: 60,
          minResults: 20,
          cooldownMinutes: 60,
        },
      });
    });

    /** @scenario "A value query without a rule, or a rule beside a rows query, is refused" */
    it("refuses a value query without a rule and a rule beside a rows query", async () => {
      const rig = followUpRig();
      const rule = { ...PASS_RATE_RULE, minResults: 20, cooldownMinutes: 60 };

      const missing = await refusal(
        rig.authoring.save({ input: draft({ query: valueQuery("mon-1") }), author: AUTHOR }),
      );
      const misplaced = await refusal(
        rig.authoring.save({
          input: draft({ query: rowsQuery("mon-1"), valueAlert: rule }),
          author: AUTHOR,
        }),
      );

      expect(missing).toMatchObject({
        code: "trigger_value_alert_rule_invalid",
        meta: { reason: "missing" },
      });
      expect(misplaced).toMatchObject({
        code: "trigger_value_alert_rule_invalid",
        meta: { reason: "not_a_value_query" },
      });
      expect(rig.store.triggers.size).toBe(0);
    });

    /** @scenario "A query that reads cost is refused to a member who may not see cost" */
    it("checks the query for the member who saves it", async () => {
      const rig = followUpRig({ refusedSaver: "user-without-cost" });
      const save = (id: string) =>
        rig.authoring.save({
          input: draft({ query: rowsQuery("mon-1"), monitorId: "mon-1" }),
          author: { id },
        });

      expect(await refusal(save("user-without-cost"))).toMatchObject({
        code: "trigger_query_invalid",
      });
      expect(rig.store.triggers.size).toBe(0);
      await expect(save(AUTHOR.id)).resolves.toMatchObject({ query: rowsQuery("mon-1") });
    });

    /** @scenario "A query that does not name the monitor is refused" */
    it("refuses a query on another evaluation", async () => {
      const rig = followUpRig();

      const error = await refusal(
        rig.authoring.save({
          input: draft({ query: rowsQuery("mon-2"), monitorId: "mon-1" }),
          author: AUTHOR,
        }),
      );

      expect(error.code).toBe("trigger_monitor_mismatch");
      expect(rig.store.triggers.size).toBe(0);
    });

    /** @scenario "The drawer refuses a query whose shape would change the automation's kind" */
    it("refuses a value query on a rows automation and a rows query on a value alert", async () => {
      const rig = followUpRig();
      await rig.seed({
        id: "rows-1",
        query: rowsQuery("mon-1"),
        matchPlan: failingResultsPlan("mon-1"),
        monitorId: "mon-1",
      });
      await rig.seed({
        id: "alert-1",
        query: valueQuery("mon-1"),
        matchPlan: valueRatePlan(),
        monitorId: "mon-1",
        triggerKind: "ALERT",
      });
      const rule = { ...PASS_RATE_RULE, minResults: 20, cooldownMinutes: 60 };

      const toValue = await refusal(
        rig.authoring.save({
          input: draft({
            triggerId: "rows-1",
            query: valueQuery("mon-1"),
            monitorId: "mon-1",
            valueAlert: rule,
          }),
          author: AUTHOR,
        }),
      );
      const toRows = await refusal(
        rig.authoring.save({
          input: draft({ triggerId: "alert-1", query: rowsQuery("mon-1"), monitorId: "mon-1" }),
          author: AUTHOR,
        }),
      );

      expect(toValue.code).toBe("trigger_kind_immutable");
      expect(toRows.code).toBe("trigger_kind_immutable");
      expect(rig.store.triggers.get("rows-1")).toMatchObject({ triggerKind: "AUTOMATION" });
      expect(rig.store.triggers.get("alert-1")).toMatchObject({ query: valueQuery("mon-1") });
    });

    /** @scenario "A query beside a filter or a graph is refused" */
    it("refuses a query beside a filterQuery", async () => {
      const rig = followUpRig();

      const error = await refusal(
        rig.authoring.save({
          input: draft({ query: rowsQuery("mon-1"), filterQuery: "status:error" }),
          author: AUTHOR,
        }),
      );

      expect(error).toMatchObject({
        code: "trigger_query_conflict",
        meta: { conflictsWith: "filterQuery" },
      });
    });
  });

  describe("given release_online_evaluations_editor is off", () => {
    /** @scenario "A query saved while the flag is off is refused" */
    it("refuses the query as unavailable", async () => {
      const rig = followUpRig({ flagOffProjects: [PROJECT] });

      const error = await refusal(
        rig.authoring.save({ input: draft({ query: rowsQuery("mon-1") }), author: AUTHOR }),
      );

      expect(error.code).toBe("trigger_query_unavailable");
      expect(rig.store.triggers.size).toBe(0);
    });
  });

  describe("given a save without a query", () => {
    /** @scenario "A monitorId or a rule without a query is refused" */
    it("refuses a monitorId or a rule beside filters", async () => {
      const rig = followUpRig();
      const filters = { "traces.error": ["true"] };

      const monitor = await refusal(
        rig.authoring.save({ input: draft({ filters, monitorId: "mon-1" }), author: AUTHOR }),
      );
      const rule = await refusal(
        rig.authoring.save({
          input: draft({
            filters,
            valueAlert: { ...PASS_RATE_RULE, minResults: 20, cooldownMinutes: 60 },
          }),
          author: AUTHOR,
        }),
      );

      expect(monitor.code).toBe("trigger_monitor_mismatch");
      expect(rule.code).toBe("trigger_value_alert_rule_invalid");
      expect(rig.store.triggers.size).toBe(0);
    });

    /** @scenario "Saving a query row with query null clears its query columns" */
    it("clears the query columns when the update states query null", async () => {
      const rig = followUpRig();
      await rig.seed({
        id: "trigger-1",
        query: rowsQuery("mon-1"),
        matchPlan: failingResultsPlan("mon-1"),
        monitorId: "mon-1",
      });

      await rig.authoring.save({
        input: draft({
          triggerId: "trigger-1",
          query: null,
          filters: { "traces.error": ["true"] },
        }),
        author: AUTHOR,
      });

      const row = await rig.triggers.findById({ projectId: PROJECT, triggerId: "trigger-1" });
      expect(row).toMatchObject({
        query: null,
        matchPlan: null,
        monitorId: null,
        queryMigration: null,
      });
    });

    /** @scenario "The drawer refuses clearing the only query of a value alert" */
    it("refuses clearing a graphless value alert's query and keeps it", async () => {
      const rig = followUpRig();
      await rig.seed({
        id: "alert-1",
        query: valueQuery("mon-1"),
        matchPlan: valueRatePlan(),
        monitorId: "mon-1",
        triggerKind: "ALERT",
      });

      const error = await refusal(
        rig.authoring.save({
          input: draft({
            triggerId: "alert-1",
            query: null,
            filters: { "traces.error": ["true"] },
          }),
          author: AUTHOR,
        }),
      );

      const row = await rig.triggers.findById({ projectId: PROJECT, triggerId: "alert-1" });
      expect(error.code).toBe("trigger_filters_required");
      expect(row).toMatchObject({ query: valueQuery("mon-1"), triggerKind: "ALERT" });
    });

    /** @scenario "A save that omits the query of a value alert is refused like a clear" */
    it("refuses filters over a graphless value alert when the query is left out", async () => {
      const rig = followUpRig();
      await rig.seed({
        id: "alert-1",
        query: valueQuery("mon-1"),
        matchPlan: valueRatePlan(),
        monitorId: "mon-1",
        triggerKind: "ALERT",
      });

      const error = await refusal(
        rig.authoring.save({
          input: draft({ triggerId: "alert-1", filters: { "traces.error": ["true"] } }),
          author: AUTHOR,
        }),
      );

      const row = await rig.triggers.findById({ projectId: PROJECT, triggerId: "alert-1" });
      expect(error.code).toBe("trigger_filters_required");
      expect(row).toMatchObject({ query: valueQuery("mon-1"), triggerKind: "ALERT" });
    });

    /** @scenario "A save that omits the query of a value alert is refused like a clear" */
    it("refuses a Slack delivery over a graphless value alert before connecting Slack", async () => {
      const rig = followUpRig();
      const connects = vi.spyOn(rig.slackConnections, "connectActionParams");
      await rig.seed({
        id: "alert-1",
        query: valueQuery("mon-1"),
        matchPlan: valueRatePlan(),
        monitorId: "mon-1",
        triggerKind: "ALERT",
      });

      const error = await refusal(
        rig.authoring.save({
          input: draft({
            triggerId: "alert-1",
            action: "SEND_SLACK_MESSAGE",
            actionParams: { slackWebhook: "https://hooks.slack.com/services/T1/B1/secret" },
            filters: { "traces.error": ["true"] },
          }),
          author: AUTHOR,
        }),
      );

      expect(error.code).toBe("trigger_filters_required");
      expect(connects).not.toHaveBeenCalled();
    });

    /** @scenario "A save that omits the query of a value alert is refused like a clear" */
    it("clears a rows query when filters are saved over it with the query left out", async () => {
      const rig = followUpRig();
      await rig.seed({
        id: "rows-1",
        query: rowsQuery("mon-1"),
        matchPlan: failingResultsPlan("mon-1"),
        monitorId: "mon-1",
      });

      await rig.authoring.save({
        input: draft({ triggerId: "rows-1", filters: { "traces.error": ["true"] } }),
        author: AUTHOR,
      });

      const row = await rig.triggers.findById({ projectId: PROJECT, triggerId: "rows-1" });
      expect(row).toMatchObject({ query: null, matchPlan: null, monitorId: null });
    });

    /** @scenario "Saving a query automation without a query or a filter keeps its query" */
    it.each([
      {
        action: "ADD_LABEL" as const,
        actionParams: { label: "needs-review", removeOnPass: false },
      },
      {
        action: "ADD_TO_ANNOTATION_QUEUE" as const,
        actionParams: { annotators: [{ id: "user-2", name: "Reviewer" }] },
      },
    ])("keeps the query of a renamed $action automation", async ({ action, actionParams }) => {
      const rig = followUpRig();
      await rig.seed({
        id: "rows-1",
        action,
        actionParams,
        query: rowsQuery("mon-1"),
        matchPlan: failingResultsPlan("mon-1"),
        monitorId: "mon-1",
      });

      await rig.authoring.save({
        input: draft({
          triggerId: "rows-1",
          name: "Renamed",
          action,
          actionParams,
          filterQuery: null,
        }),
        author: AUTHOR,
      });

      const row = await rig.triggers.findById({ projectId: PROJECT, triggerId: "rows-1" });
      expect(row).toMatchObject({
        name: "Renamed",
        action,
        actionParams,
        query: rowsQuery("mon-1"),
        matchPlan: { subject: "evaluations", shape: "rows" },
        monitorId: "mon-1",
      });
    });

    /** @scenario "Emptying the filter of an automation is refused, whatever query it derived" */
    it("refuses an emptied filter over a query derived from it", async () => {
      const rig = followUpRig();
      await rig.seed({
        id: "rows-1",
        query: rowsQuery("mon-1"),
        matchPlan: failingResultsPlan("mon-1"),
        filterQuery: "status:error",
      });

      const error = await refusal(
        rig.authoring.save({
          input: draft({ triggerId: "rows-1", filterQuery: null }),
          author: AUTHOR,
        }),
      );

      expect(error.code).toBe("trigger_filters_required");
    });

    /** @scenario "A save without a query writes the same row as before" */
    it("writes no query columns", async () => {
      const rig = followUpRig();

      const saved = await rig.authoring.save({
        input: draft({ filters: { "traces.error": ["true"] } }),
        author: AUTHOR,
      });

      expect(saved).toMatchObject({
        query: null,
        matchPlan: null,
        monitorId: null,
        triggerKind: "AUTOMATION",
        filters: { "traces.error": ["true"] },
        notificationCadence: "5min_digest",
      });
    });
  });
});
