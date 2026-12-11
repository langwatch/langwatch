/**
 * @see modules/staff-access/specs/staff-access-functions-platform.feature
 * The staff reads over sent alerts, over the memory twin of TriggerSent and the process store.
 */
import type { Trigger } from "@langwatch/automation-contract";
import { InMemoryProcessStore, SCHEDULED_SINGLETON_PROJECT_ID } from "@langwatch/eventing";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  TRIGGER_SENT_PRUNE_INTENT,
  TRIGGER_SENT_RETENTION_PROCESS_NAME,
} from "../../eventing/trigger-sent-retention.process.ts";
import { MemoryAutomationStore } from "../../repositories/memory/memory.automation.store.ts";
import { MemoryTriggerSentCensusRepository } from "../../repositories/memory/memory.trigger-sent-census.repository.ts";
import { AutomationEvaluationTriggerFilterService } from "../automation-evaluation-trigger-filter.service.ts";
import { AutomationOpsReadsService } from "../automation-ops-reads.service.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const NOW = Date.parse("2026-12-10T12:00:00Z");
const at = (ms: number) => Temporal.Instant.fromEpochMilliseconds(ms);
const REF = {
  processName: TRIGGER_SENT_RETENTION_PROCESS_NAME,
  projectId: SCHEDULED_SINGLETON_PROJECT_ID,
  processKey: TRIGGER_SENT_RETENTION_PROCESS_NAME,
};

function triggerOf(
  id: string,
  filters: Record<string, unknown>,
  filterQuery: string | null,
): Trigger {
  return {
    id,
    projectId: "project_acme",
    name: id,
    action: "SEND_EMAIL",
    triggerKind: "ALERT",
    actionParams: {},
    filters,
    filterQuery,
    active: true,
    deleted: false,
    pausedReason: null,
    pausedAt: null,
    message: null,
    alertType: null,
    customGraphId: null,
    notificationCadence: "immediate",
    traceDebounceMs: 0,
    templates: {
      slackTemplateType: null,
      slackTemplate: null,
      emailSubjectTemplate: null,
      emailBodyTemplate: null,
    },
    createdAt: new Date(NOW),
    updatedAt: new Date(NOW),
    lastRunAt: null,
  };
}

function serviceOver({
  memory,
  processStore,
}: {
  memory: MemoryAutomationStore;
  processStore: InMemoryProcessStore;
}) {
  return AutomationOpsReadsService.create({
    census: MemoryTriggerSentCensusRepository.create(memory),
    processStore,
    evaluationFilters: AutomationEvaluationTriggerFilterService.create({
      classifyQuery: ({ query }) =>
        ({ evaluations: query.includes("evaluations.") }) as ReturnType<
          Parameters<typeof AutomationEvaluationTriggerFilterService.create>[0]["classifyQuery"]
        >,
    }),
    now: () => at(NOW),
  });
}

describe("AutomationOpsReadsService", () => {
  describe("given the prune woke twice, finished once, and rows of every age", () => {
    /** @scenario "automation.trigger_sent_retention answers the prune's last runs and the rows it has left" */
    it("answers the last wake, the finished and pending runs, and the rows past retention", async () => {
      const memory = MemoryAutomationStore.create();
      memory.sends.push(
        { triggerId: "t1", traceId: "a", projectId: "p", createdAt: at(NOW - 100 * DAY_MS) },
        { triggerId: "t1", traceId: "b", projectId: "p", createdAt: at(NOW - DAY_MS) },
      );
      memory.graphTriggerSent.push({
        id: "open",
        triggerId: "t2",
        projectId: "p",
        customGraphId: "g",
        source: undefined,
        createdAt: at(NOW - 200 * DAY_MS),
        resolvedAt: null,
      });
      const processStore = InMemoryProcessStore.createForTesting();
      const yesterday = NOW - DAY_MS;
      await processStore.commit({
        ref: REF,
        tenantId: SCHEDULED_SINGLETON_PROJECT_ID,
        sourceEventId: null,
        expectedRevision: 0,
        state: { lastPruneAt: NOW - HOUR_MS },
        nextWakeAt: NOW + 23 * HOUR_MS,
        messages: [yesterday, NOW - HOUR_MS].map((scheduledFor) => ({
          messageKey: `prune:${scheduledFor}`,
          intentType: TRIGGER_SENT_PRUNE_INTENT,
          payload: { scheduledFor },
          traceCarrier: {},
        })),
        now: NOW - HOUR_MS,
      });
      const [first] = await processStore.leaseDueMessages({
        now: NOW,
        limit: 1,
        leaseDurationMs: 60_000,
      });
      await processStore.markDispatched({
        identity: {
          processName: REF.processName,
          projectId: REF.projectId,
          messageKey: first!.messageKey,
        },
        leaseToken: first!.leaseToken,
        now: NOW,
      });

      const retention = await serviceOver({ memory, processStore }).getTriggerSentRetention();

      expect(retention).toEqual({
        retentionDays: 90,
        lastWakeAt: NOW - HOUR_MS,
        nextWakeAt: NOW + 23 * HOUR_MS,
        prunes: { dispatched: 1, pending: 1, retrying: 0, dead: 0 },
        lastFinishedPruneAt: Number(first!.messageKey.slice("prune:".length)),
        rows: 3,
        expiredRows: 2,
        prunableRows: 1,
        oldestRowAt: NOW - 200 * DAY_MS,
      });
    });

    it("answers no runs and an empty table when the prune never woke", async () => {
      const retention = await serviceOver({
        memory: MemoryAutomationStore.create(),
        processStore: InMemoryProcessStore.createForTesting(),
      }).getTriggerSentRetention();

      expect(retention).toMatchObject({
        lastWakeAt: null,
        nextWakeAt: null,
        lastFinishedPruneAt: null,
        rows: 0,
        oldestRowAt: null,
      });
    });
  });

  describe("given trace fires of an evaluation alert, a query alert and a plain trace alert", () => {
    /** @scenario "automation.alert_fire_lag keeps only triggers that read evaluations" */
    it("answers the fires of triggers whose filters read evaluations, newest first", async () => {
      const memory = MemoryAutomationStore.create();
      memory.triggers.set("legacy", triggerOf("legacy", { "evaluations.passed": ["false"] }, null));
      memory.triggers.set("query", triggerOf("query", {}, "evaluations.score:<0.5"));
      memory.triggers.set("plain", triggerOf("plain", { "metadata.user_id": ["u"] }, null));
      const fire = (triggerId: string, traceId: string, ms: number) => ({
        triggerId,
        traceId,
        projectId: "project_acme",
        createdAt: at(ms),
      });
      memory.sends.push(
        fire("legacy", "t1", NOW - 3 * HOUR_MS),
        fire("query", "t2", NOW - HOUR_MS),
        fire("plain", "t3", NOW - HOUR_MS),
        fire("legacy", "t4", NOW - 3 * DAY_MS),
      );

      const fires = await serviceOver({
        memory,
        processStore: InMemoryProcessStore.createForTesting(),
      }).findEvaluationAlertFires({ since: NOW - DAY_MS, until: NOW, limit: 10 });

      expect(fires).toEqual([
        { projectId: "project_acme", triggerId: "query", traceId: "t2", firedAt: NOW - HOUR_MS },
        {
          projectId: "project_acme",
          triggerId: "legacy",
          traceId: "t1",
          firedAt: NOW - 3 * HOUR_MS,
        },
      ]);
    });
  });
});
