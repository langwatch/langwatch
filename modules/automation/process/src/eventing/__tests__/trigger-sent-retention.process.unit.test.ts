/**
 * @vitest-environment node
 * The daily TriggerSent prune as the automations pipeline registers it.
 * Spec: modules/automation/specs/trigger-sent-retention.feature.
 */
import { buildIntentAccessor } from "@langwatch/eventing";
import { describe, expect, it, vi } from "vitest";

import { automationProcessDefinition } from "../../__tests__/fixtures/pipeline-test-harness.ts";
import type { AutomationIntentRetentionRepository } from "../../repositories/automation-intent-retention.repository.ts";
import type { TriggerSentRetentionRepository } from "../../repositories/trigger-sent-retention.repository.ts";
import {
  TRIGGER_SENT_PRUNE_BATCH_SIZE,
  TRIGGER_SENT_PRUNE_INTERVAL_MS,
  TRIGGER_SENT_PRUNE_MAX_ROWS_PER_RUN,
  TRIGGER_SENT_RETENTION_MS,
  TRIGGER_SENT_RETENTION_PROCESS_NAME,
} from "../trigger-sent-retention.process.ts";

const WAKE_AT = 1_000_000_000_000;

/** Wakes the registered process manager and runs the intent it emits, as the outbox would. */
type DeleteExpiredBatch = TriggerSentRetentionRepository["deleteExpiredBatch"];
type DeleteDispatchedBefore = AutomationIntentRetentionRepository["deleteDispatchedBefore"];

async function wakeAndRun({
  deleteExpiredBatch,
  deleteDispatchedBefore = vi.fn<DeleteDispatchedBefore>().mockResolvedValue(0),
}: {
  deleteExpiredBatch: DeleteExpiredBatch;
  deleteDispatchedBefore?: DeleteDispatchedBefore;
}) {
  const triggerSentRetention: TriggerSentRetentionRepository = { deleteExpiredBatch };
  const retention: AutomationIntentRetentionRepository = { deleteDispatchedBefore };
  const definition = automationProcessDefinition({
    name: TRIGGER_SENT_RETENTION_PROCESS_NAME,
    triggerSentRetention,
    retention,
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
    processName: TRIGGER_SENT_RETENTION_PROCESS_NAME,
    projectId: "__global__",
    processKey: TRIGGER_SENT_RETENTION_PROCESS_NAME,
    tenantId: "__global__",
    messageKey: intent.messageKey,
    attempt: 1,
  });
  return { wake, triggerSentRetention, deleteDispatchedBefore };
}

describe("the TriggerSent retention process manager", () => {
  describe("when the automations pipeline is built", () => {
    /** @scenario "The trigger-sent prune wakes once a day and asks for one prune" */
    it("schedules a daily wake that emits one prune intent keyed by the wake instant", () => {
      const definition = automationProcessDefinition({ name: TRIGGER_SENT_RETENTION_PROCESS_NAME });

      expect(definition.config.schedule).toEqual({ everyMs: TRIGGER_SENT_PRUNE_INTERVAL_MS });
      expect(TRIGGER_SENT_PRUNE_INTERVAL_MS).toBe(24 * 60 * 60 * 1000);
      expect(definition.config.eventTypes).toEqual([]);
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
      expect(wake).toEqual({
        state: { lastPruneAt: WAKE_AT },
        intents: [
          {
            messageKey: `prune:${WAKE_AT}`,
            intentType: "pruneTriggerSent",
            payload: { scheduledFor: WAKE_AT },
          },
        ],
      });
    });
  });

  describe("given more expired rows than one run may delete", () => {
    /** @scenario "The trigger-sent prune deletes in bounded batches up to a cap per run" */
    it("deletes in batches of at most five thousand, stops at the cap and prunes its outbox", async () => {
      const deleteExpiredBatch = vi.fn<DeleteExpiredBatch>(async ({ limit }) => limit);
      const deleteDispatchedBefore = vi.fn<DeleteDispatchedBefore>().mockResolvedValue(3);

      await wakeAndRun({ deleteExpiredBatch, deleteDispatchedBefore });

      const limits = deleteExpiredBatch.mock.calls.map(([input]) => input.limit);
      expect(Math.max(...limits)).toBe(TRIGGER_SENT_PRUNE_BATCH_SIZE);
      expect(TRIGGER_SENT_PRUNE_BATCH_SIZE).toBe(5_000);
      expect(limits.reduce((sum, limit) => sum + limit, 0)).toBe(
        TRIGGER_SENT_PRUNE_MAX_ROWS_PER_RUN,
      );
      expect(deleteExpiredBatch).toHaveBeenCalledWith(
        expect.objectContaining({
          before: expect.objectContaining({
            epochMilliseconds: WAKE_AT - TRIGGER_SENT_RETENTION_MS,
          }),
        }),
      );
      expect(TRIGGER_SENT_RETENTION_MS).toBe(90 * 24 * 60 * 60 * 1000);
      expect(deleteDispatchedBefore).toHaveBeenCalledWith({
        processName: TRIGGER_SENT_RETENTION_PROCESS_NAME,
        before: WAKE_AT - 7 * 24 * 60 * 60 * 1000,
      });
    });
  });

  describe("given fewer expired rows than one batch", () => {
    /** @scenario "The trigger-sent prune stops at the first short batch" */
    it("deletes them with one statement and stops", async () => {
      const deleteExpiredBatch = vi.fn<DeleteExpiredBatch>().mockResolvedValue(12);

      await wakeAndRun({ deleteExpiredBatch });

      expect(deleteExpiredBatch).toHaveBeenCalledTimes(1);
    });
  });
});
