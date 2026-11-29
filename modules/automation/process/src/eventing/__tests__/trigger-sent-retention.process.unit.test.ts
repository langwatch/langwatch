/**
 * @vitest-environment node
 * The daily TriggerSent prune as the automations pipeline registers it, over the memory twins.
 * Spec: modules/automation/specs/trigger-sent-retention.feature.
 */
import { buildIntentAccessor, InMemoryProcessStore } from "@langwatch/eventing";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { automationProcessDefinition } from "../../__tests__/fixtures/pipeline-test-harness.ts";
import { MemoryAutomationStore } from "../../repositories/memory/memory.automation.store.ts";
import { MemoryTriggerSentRetentionRepository } from "../../repositories/memory/memory.trigger-sent-retention.repository.ts";
import { TriggerSentRetentionRepository } from "../../repositories/trigger-sent-retention.repository.ts";
import { pruneTriggerSent } from "../trigger-sent-retention.intent.ts";
import {
  TRIGGER_SENT_PRUNE_BATCH_SIZE,
  TRIGGER_SENT_PRUNE_INTENT,
  TRIGGER_SENT_PRUNE_INTERVAL_MS,
  TRIGGER_SENT_PRUNE_MAX_ROWS_PER_RUN,
  TRIGGER_SENT_RETENTION_PROCESS_NAME,
} from "../trigger-sent-retention.process.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const WAKE_AT = 1_000_000_000_000;
const daysAgo = (days: number) => Temporal.Instant.fromEpochMilliseconds(WAKE_AT - days * DAY_MS);
const GLOBAL_REF = {
  processName: TRIGGER_SENT_RETENTION_PROCESS_NAME,
  projectId: "__global__",
  processKey: TRIGGER_SENT_RETENTION_PROCESS_NAME,
};

/** One row of every age and state in each of the three memory shapes of TriggerSent. */
function seededStore(): MemoryAutomationStore {
  const memory = MemoryAutomationStore.create();
  const fire = (id: string, row: { graph: boolean; created: number; resolved: number | null }) =>
    memory.fires.push({
      id,
      triggerId: "trigger-1",
      projectId: "project-1",
      customGraphId: row.graph ? "graph-1" : null,
      createdAt: new Date(daysAgo(row.created).epochMilliseconds),
      resolvedAt: row.resolved === null ? null : new Date(daysAgo(row.resolved).epochMilliseconds),
    });
  fire("fire-trace-old", { graph: false, created: 100, resolved: null });
  fire("fire-trace-recent", { graph: false, created: 10, resolved: null });
  fire("fire-graph-open", { graph: true, created: 200, resolved: null });
  fire("fire-graph-resolved-old", { graph: true, created: 120, resolved: 95 });
  fire("fire-graph-resolved-recently", { graph: true, created: 100, resolved: 10 });
  fire("fire-report-old", { graph: false, created: 100, resolved: null });
  fire("fire-report-recent", { graph: false, created: 10, resolved: null });
  const send = (traceId: string, created: number) =>
    memory.sends.push({
      triggerId: "trigger-1",
      traceId,
      projectId: "project-1",
      createdAt: daysAgo(created),
    });
  send("send-old", 100);
  send("send-recent", 10);
  const incident = (id: string, row: { created: number; resolved: number | null }) =>
    memory.graphTriggerSent.push({
      id,
      triggerId: "trigger-1",
      projectId: "project-1",
      customGraphId: "graph-1",
      source: undefined,
      createdAt: daysAgo(row.created),
      resolvedAt: row.resolved === null ? null : daysAgo(row.resolved),
    });
  incident("incident-open", { created: 200, resolved: null });
  incident("incident-resolved-old", { created: 120, resolved: 95 });
  incident("incident-resolved-recently", { created: 100, resolved: 10 });
  return memory;
}

function remaining(memory: MemoryAutomationStore): string[] {
  return [
    ...memory.fires.map(({ id }) => id),
    ...memory.sends.map(({ traceId }) => traceId),
    ...memory.graphTriggerSent.map(({ id }) => id),
  ].toSorted();
}

/** A delivered prune row of the given age in the process store, as an earlier run leaves it. */
async function dispatchedPruneRow(store: InMemoryProcessStore, dispatchedAt: number) {
  await store.appendIntents({
    ref: GLOBAL_REF,
    tenantId: "__global__",
    sourceEventId: null,
    messages: [
      {
        messageKey: `prune:${dispatchedAt}`,
        intentType: TRIGGER_SENT_PRUNE_INTENT,
        payload: { scheduledFor: dispatchedAt },
        traceCarrier: {},
      },
    ],
    now: dispatchedAt,
  });
  const [leased] = await store.leaseDueMessages({
    now: dispatchedAt,
    limit: 1,
    leaseDurationMs: 1_000,
    processNames: [TRIGGER_SENT_RETENTION_PROCESS_NAME],
  });
  await store.markDispatched({
    identity: leased!,
    leaseToken: leased!.leaseToken,
    now: dispatchedAt,
  });
}

/** A table with more expired rows than any run reaches: every batch comes back full. */
class EndlessExpiredRows extends TriggerSentRetentionRepository {
  readonly limits: number[] = [];

  async deleteExpiredBatch({ limit }: { limit: number }): Promise<number> {
    this.limits.push(limit);
    return limit;
  }
}

/** Wakes the registered process manager and runs the intent it emits, as the outbox would. */
async function wakeAndRun({
  memory,
  processStore,
  triggerSentRetention = MemoryTriggerSentRetentionRepository.create(memory),
}: {
  memory: MemoryAutomationStore;
  processStore: InMemoryProcessStore;
  triggerSentRetention?: TriggerSentRetentionRepository;
}) {
  const definition = automationProcessDefinition({
    name: TRIGGER_SENT_RETENTION_PROCESS_NAME,
    triggerSentRetention,
    retention: processStore,
  });
  const wake = definition.config.onWake!(
    { lastPruneAt: null },
    {
      at: WAKE_AT,
      now: WAKE_AT,
      key: TRIGGER_SENT_RETENTION_PROCESS_NAME,
      projectId: "__global__",
      intent: buildIntentAccessor(definition.config.intents),
    },
  );
  const intent = wake.intents![0]!;
  await definition.config.intents[intent.intentType]!.run(intent.payload, {
    ...GLOBAL_REF,
    tenantId: "__global__",
    messageKey: intent.messageKey,
    attempt: 1,
  });
  return wake;
}

const RETAINED = [
  "fire-report-recent",
  "fire-graph-open",
  "fire-graph-resolved-recently",
  "fire-trace-recent",
  "incident-open",
  "incident-resolved-recently",
  "send-recent",
].toSorted();

describe("the TriggerSent retention process manager", () => {
  describe("when the automations pipeline is built", () => {
    /** @scenario "The trigger-sent prune wakes once a day and asks for one prune" */
    it("schedules a daily wake that emits one prune intent keyed by the wake instant", async () => {
      const definition = automationProcessDefinition({ name: TRIGGER_SENT_RETENTION_PROCESS_NAME });
      expect(definition.config.schedule).toEqual({ everyMs: TRIGGER_SENT_PRUNE_INTERVAL_MS });
      expect(TRIGGER_SENT_PRUNE_INTERVAL_MS).toBe(DAY_MS);
      expect(definition.config.eventTypes).toEqual([]);

      const wake = await wakeAndRun({
        memory: MemoryAutomationStore.create(),
        processStore: InMemoryProcessStore.createForTesting(),
      });

      expect(wake).toEqual({
        state: { lastPruneAt: WAKE_AT },
        intents: [
          {
            messageKey: `prune:${WAKE_AT}`,
            intentType: TRIGGER_SENT_PRUNE_INTENT,
            payload: { scheduledFor: WAKE_AT },
          },
        ],
      });
    });
  });

  describe("given more expired rows than one run may delete", () => {
    /** @scenario "The trigger-sent prune deletes in bounded batches up to a cap per run" */
    it("deletes up to the cap in batches, keeps the rest for the next run and prunes its outbox", async () => {
      const memory = seededStore();
      const processStore = InMemoryProcessStore.createForTesting();
      await dispatchedPruneRow(processStore, WAKE_AT - 8 * DAY_MS);
      await dispatchedPruneRow(processStore, WAKE_AT - DAY_MS);
      const repository = MemoryTriggerSentRetentionRepository.create(memory);
      const limits: number[] = [];
      const counting = {
        deleteExpiredBatch: (input: Parameters<typeof repository.deleteExpiredBatch>[0]) => {
          limits.push(input.limit);
          return repository.deleteExpiredBatch(input);
        },
      };

      await pruneTriggerSent({
        triggerSent: counting,
        retention: processStore,
        batchSize: 2,
        maxRowsPerRun: 3,
      })({ scheduledFor: WAKE_AT });

      expect(limits).toEqual([2, 1]);
      expect(remaining(memory)).toHaveLength(RETAINED.length + 2);
      const kept = await processStore.findMessagesByRef({ ref: GLOBAL_REF });
      expect(kept.map(({ messageKey }) => messageKey)).toEqual([`prune:${WAKE_AT - DAY_MS}`]);

      await pruneTriggerSent({
        triggerSent: counting,
        retention: processStore,
        batchSize: 2,
        maxRowsPerRun: 3,
      })({ scheduledFor: WAKE_AT });

      expect(remaining(memory)).toEqual(RETAINED);
    });
  });

  describe("given a table with more expired rows than the registered cap", () => {
    /** @scenario "The trigger-sent prune deletes in bounded batches up to a cap per run" */
    it("asks five thousand rows a statement and two hundred thousand in all", async () => {
      const table = new EndlessExpiredRows();

      await wakeAndRun({
        memory: MemoryAutomationStore.create(),
        processStore: InMemoryProcessStore.createForTesting(),
        triggerSentRetention: table,
      });

      expect(TRIGGER_SENT_PRUNE_BATCH_SIZE).toBe(5_000);
      expect(TRIGGER_SENT_PRUNE_MAX_ROWS_PER_RUN).toBe(200_000);
      expect(table.limits[0]).toBe(5_000);
      expect(Math.max(...table.limits)).toBe(5_000);
      expect(table.limits.reduce((sum, limit) => sum + limit, 0)).toBe(200_000);
    });
  });

  describe("given rows of every age and state, fewer than one batch", () => {
    /** @scenario "The memory twin keeps a resolved incident while only an open claim is newer" */
    it("keeps the resolved incident when the only newer row is an open claim", async () => {
      const memory = MemoryAutomationStore.create();
      const rows = [
        { id: "claimed-resolved", created: 120, resolved: 110 as number | null },
        { id: "claimed-open", created: 5, resolved: null },
      ];
      for (const row of rows) {
        memory.graphTriggerSent.push({
          id: row.id,
          triggerId: "trigger-claimed",
          projectId: "project-1",
          customGraphId: "graph-1",
          source: undefined,
          createdAt: daysAgo(row.created),
          resolvedAt: row.resolved === null ? null : daysAgo(row.resolved),
        });
        memory.fires.push({
          id: `fire-${row.id}`,
          triggerId: "trigger-claimed",
          projectId: "project-1",
          customGraphId: "graph-1",
          createdAt: new Date(daysAgo(row.created).epochMilliseconds),
          resolvedAt:
            row.resolved === null ? null : new Date(daysAgo(row.resolved).epochMilliseconds),
        });
      }

      await wakeAndRun({ memory, processStore: InMemoryProcessStore.createForTesting() });

      expect(remaining(memory)).toEqual([
        "claimed-open",
        "claimed-resolved",
        "fire-claimed-open",
        "fire-claimed-resolved",
      ]);
    });

    /** @scenario "The memory twin keeps a trigger's latest graph-alert row however old" */
    it("keeps the latest incident of a trigger whose incidents all resolved long ago", async () => {
      const memory = MemoryAutomationStore.create();
      for (const [id, created, resolved] of [
        ["quiet-oldest", 150, 140],
        ["quiet-older", 130, 125],
        ["quiet-latest", 110, 100],
      ] as const) {
        memory.graphTriggerSent.push({
          id,
          triggerId: "trigger-quiet",
          projectId: "project-1",
          customGraphId: "graph-1",
          source: undefined,
          createdAt: daysAgo(created),
          resolvedAt: daysAgo(resolved),
        });
        memory.fires.push({
          id: `fire-${id}`,
          triggerId: "trigger-quiet",
          projectId: "project-1",
          customGraphId: "graph-1",
          createdAt: new Date(daysAgo(created).epochMilliseconds),
          resolvedAt: new Date(daysAgo(resolved).epochMilliseconds),
        });
      }

      await wakeAndRun({ memory, processStore: InMemoryProcessStore.createForTesting() });

      expect(remaining(memory)).toEqual(["fire-quiet-latest", "quiet-latest"]);
    });

    /** @scenario "The memory twin prunes a report fire past retention and keeps a recent one" */
    it("prunes a report fire past retention and keeps a recent one", async () => {
      const memory = seededStore();

      await wakeAndRun({ memory, processStore: InMemoryProcessStore.createForTesting() });

      expect(remaining(memory)).not.toContain("fire-report-old");
      expect(remaining(memory)).toContain("fire-report-recent");
    });

    /** @scenario "The trigger-sent prune stops at the first short batch" */
    it("deletes the expired fires, claims and resolved incidents, never an open incident", async () => {
      const memory = seededStore();

      await wakeAndRun({ memory, processStore: InMemoryProcessStore.createForTesting() });

      expect(remaining(memory)).toEqual(RETAINED);
    });
  });
});
