/** @see modules/automation/specs/automation.feature */
import type { TriggerMatchRecordedEventData, TriggerSummary } from "@langwatch/automation-contract";
import { describe, expect, it } from "vitest";

import {
  failingResultsPlan,
  fixedQueryFlag,
  microbatchPlan,
  recordingMicrobatchQueue,
  tracesRowsPlan,
} from "../../__tests__/testing.ts";
import { triggerQueryDigest } from "../../rules/trigger-settlement.rules.ts";
import { handleTraceAlertTriggerMatch } from "../trace-alert-trigger-match.subscriber.ts";

function trigger(id: string, filters: Record<string, unknown>): TriggerSummary {
  return {
    id,
    projectId: "project-1",
    name: id,
    action: "SEND_EMAIL",
    triggerKind: "AUTOMATION",
    actionParams: {},
    filters,
    filterQuery: null,
    alertType: "WARNING",
    message: "",
    customGraphId: null,
    notificationCadence: "immediate",
    traceDebounceMs: 30_000,
    templates: {
      slackTemplateType: null,
      slackTemplate: null,
      emailSubjectTemplate: null,
      emailBodyTemplate: null,
    },
  };
}

function harness() {
  const reads: string[] = [];
  const counted: { path: string; count: number }[] = [];
  const matches: (TriggerMatchRecordedEventData & { tenantId: string; occurredAt: number })[] = [];
  const deps = {
    triggers: {
      findActiveTraceTriggersForProject: async (projectId: string) => {
        reads.push(projectId);
        return [
          trigger("trace-only", { "spans.model": ["gpt-5"] }),
          trigger("reads-evaluations", { "evaluations.evaluator_id": ["evaluator-1"] }),
        ];
      },
    },
    triggerMatches: {
      send: async (input: (typeof matches)[number]) => {
        matches.push(input);
      },
    },
    metrics: {
      countRecorded: (input: { path: string; count: number }) => {
        counted.push(input);
      },
    },
    queryFlag: fixedQueryFlag(false),
    microbatchQueue: recordingMicrobatchQueue(),
  };
  return { deps, reads, matches, counted };
}

describe("handleTraceAlertTriggerMatch", () => {
  describe("given a project with one active trace automation", () => {
    describe("when an ingested trace reaches the alert subscriber", () => {
      /** @scenario "A trace alert is matched and recorded from the worker" */
      it("records one match through the recorder naming the trigger, its action and the action class", async () => {
        const matches: Parameters<
          Parameters<typeof handleTraceAlertTriggerMatch>[0]["triggerMatches"]["send"]
        >[0][] = [];

        await handleTraceAlertTriggerMatch(
          {
            triggers: {
              findActiveTraceTriggersForProject: async () => [
                { ...trigger("only-automation", {}), action: "ADD_TO_DATASET" },
              ],
            },
            triggerMatches: { send: async (match) => void matches.push(match) },
            metrics: { countRecorded: () => undefined },
            queryFlag: fixedQueryFlag(false),
            microbatchQueue: recordingMicrobatchQueue(),
          },
          { occurredAt: 2_000 },
          { tenantId: "project-1", aggregateId: "trace-9" },
        );

        expect(matches).toHaveLength(1);
        expect(matches[0]).toMatchObject({
          tenantId: "project-1",
          traceId: "trace-9",
          triggerId: "only-automation",
          action: "ADD_TO_DATASET",
          actionClass: "persist",
        });
      });
    });
  });

  describe("given a trace-only automation and one that reads evaluations", () => {
    describe("when trace hands over a settled trace", () => {
      /** @scenario "An origin-guarded trace records a match per trace trigger that reads no evaluation" */
      it("records one match for the trace-only automation", async () => {
        const { deps, matches } = harness();

        await handleTraceAlertTriggerMatch(
          deps,
          { occurredAt: 1_000 },
          { tenantId: "project-1", aggregateId: "trace-1" },
        );

        expect(matches).toEqual([
          {
            tenantId: "project-1",
            occurredAt: 1_000,
            triggerId: "trace-only",
            traceId: "trace-1",
            action: "SEND_EMAIL",
            actionClass: "notify",
            traceDebounceMs: 30_000,
            notificationCadence: "immediate",
          },
        ]);
      });
    });

    describe("when the matches are recorded", () => {
      /** @scenario "Match-record volume is measured for the team, not capped" */
      it("counts every record written on the team metric", async () => {
        const { deps, counted } = harness();

        await handleTraceAlertTriggerMatch(
          deps,
          { occurredAt: 1_000 },
          { tenantId: "project-1", aggregateId: "trace-1" },
        );

        expect(counted).toEqual([{ path: "trace", count: 1 }]);
      });

      /** @scenario "Recording a match consumes nothing" */
      it("records through triggers, the match recorder and the metric alone", async () => {
        const { deps, matches } = harness();

        await handleTraceAlertTriggerMatch(
          deps,
          { occurredAt: 1_000 },
          { tenantId: "project-1", aggregateId: "trace-1" },
        );

        expect({ deps: Object.keys(deps), recorded: matches.length }).toEqual({
          deps: ["triggers", "triggerMatches", "metrics", "queryFlag", "microbatchQueue"],
          recorded: 1,
        });
      });
    });

    describe("when the event names no trace", () => {
      /** @scenario "A trace event with no aggregate records no match" */
      it("reads nothing and records nothing", async () => {
        const { deps, reads, matches } = harness();

        await handleTraceAlertTriggerMatch(deps, { occurredAt: 1_000 }, { tenantId: "project-1" });

        expect({ reads, matches }).toEqual({ reads: [], matches: [] });
      });
    });
  });

  describe("given triggers written as one statement", () => {
    const overTraces = {
      ...trigger("over-traces", {}),
      query: "SELECT TraceId FROM traces WHERE TotalCost > 0.5",
      matchPlan: tracesRowsPlan("metadata.cost:>0.5"),
    };
    const overEvaluations = {
      ...trigger("over-evaluations", {}),
      query: "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0",
      matchPlan: failingResultsPlan("monitor_1"),
    };

    async function settle(input: { flagOn: boolean; triggers: TriggerSummary[] }) {
      const sent: TriggerMatchRecordedEventData[] = [];
      await handleTraceAlertTriggerMatch(
        {
          triggers: { findActiveTraceTriggersForProject: async () => input.triggers },
          triggerMatches: { send: async (match) => void sent.push(match) },
          metrics: { countRecorded: () => undefined },
          queryFlag: fixedQueryFlag(input.flagOn),
          microbatchQueue: recordingMicrobatchQueue(),
        },
        { occurredAt: 1_000 },
        { tenantId: "project-1", aggregateId: "trace-1" },
      );
      return { ids: sent.map((match) => match.triggerId), sent };
    }

    describe("when a statement trigger's match is recorded", () => {
      /** @scenario "A match checked against an earlier query is not confirmed by it" */
      it("records the digest of the query it was checked against", async () => {
        const { sent } = await settle({ flagOn: true, triggers: [overTraces] });

        expect(sent[0]?.checkedQuery).toBe(triggerQueryDigest(overTraces.query));
      });
    });

    describe("when the editor flag is on and a trace settles", () => {
      /** @scenario "An evaluations trigger fires only from the evaluation event, never from the trace event" */
      it("records the traces statement and not the evaluations one", async () => {
        const { ids } = await settle({ flagOn: true, triggers: [overTraces, overEvaluations] });
        expect(ids).toEqual(["over-traces"]);
      });
    });

    describe("when the editor flag is off and a trace settles", () => {
      /** @scenario "With the flag off a trigger that has only a query matches nothing" */
      it("records nothing for a trigger with only a query, never reading its empty filters as every trace", async () => {
        const { ids } = await settle({ flagOn: false, triggers: [overTraces, overEvaluations] });
        expect(ids).toEqual([]);
      });

      /** @scenario "With the flag off a trigger that also has filterQuery keeps matching by it" */
      it("records a trigger that also has a filterQuery, as before", async () => {
        const { ids } = await settle({
          flagOn: false,
          triggers: [{ ...overTraces, filterQuery: "metadata.cost:>1" }],
        });
        expect(ids).toEqual(["over-traces"]);
      });
    });
  });

  describe("given a project with a micro-batch trigger on traces", () => {
    const onRefunds = {
      ...trigger("on-refunds", {}),
      query:
        "SELECT TraceId FROM traces WHERE positionCaseInsensitive(CapturedOutput, 'refund') > 0",
      matchPlan: microbatchPlan(),
    };
    const overCost = {
      ...trigger("over-cost", {}),
      query: "SELECT TraceId FROM traces WHERE TotalCost > 0.5",
      matchPlan: tracesRowsPlan("metadata.cost:>0.5"),
    };

    async function settle(triggers: TriggerSummary[]) {
      const sent: TriggerMatchRecordedEventData[] = [];
      const microbatchQueue = recordingMicrobatchQueue();
      await handleTraceAlertTriggerMatch(
        {
          triggers: { findActiveTraceTriggersForProject: async () => triggers },
          triggerMatches: { send: async (match) => void sent.push(match) },
          metrics: { countRecorded: () => undefined },
          queryFlag: fixedQueryFlag(true),
          microbatchQueue,
        },
        { occurredAt: 1_000 },
        { tenantId: "project-1", aggregateId: "trace-1" },
      );
      return { sent: sent.map((match) => match.triggerId), appended: microbatchQueue.appended };
    }

    describe("when a trace of the project settles", () => {
      /** @scenario "A settled trace is queued only when the project has a micro-batch trigger on traces" */
      it("queues the trace once and records no match for that trigger", async () => {
        const withMicrobatch = await settle([onRefunds, overCost]);
        expect(withMicrobatch.sent).toEqual(["over-cost"]);
        expect(withMicrobatch.appended).toEqual([
          {
            projectId: "project-1",
            subject: "traces",
            traceId: "trace-1",
            evaluationId: null,
            occurredAt: 1_000,
          },
        ]);

        const inMemoryOnly = await settle([overCost]);
        expect(inMemoryOnly.appended).toEqual([]);
      });
    });
  });
});
