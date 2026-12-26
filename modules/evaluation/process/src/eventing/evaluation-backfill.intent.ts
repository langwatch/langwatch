import type { RunOnlineEvaluationBackfillCommandData } from "./evaluation-backfill.process.ts";

export type BackfillTickDeps = Readonly<{
  /** The backfills that are running, the longest running first. */
  findRunning: () => Promise<readonly Readonly<{ projectId: string; id: string }>[]>;
  /** Sends one backfill's run; the backfill and the tick key it. */
  sendRun: (data: RunOnlineEvaluationBackfillCommandData) => Promise<void>;
}>;

/** One run per running backfill; a send that fails throws, so the outbox retries. */
export function runBackfillTick(
  deps: BackfillTickDeps,
): (payload: { scheduledFor: number }) => Promise<void> {
  return async ({ scheduledFor }): Promise<void> => {
    const running = await deps.findRunning();
    const sent = await Promise.allSettled(
      running.map(({ projectId, id }) =>
        deps.sendRun({
          tenantId: projectId,
          backfillId: id,
          tickAt: scheduledFor,
          occurredAt: scheduledFor,
        }),
      ),
    );
    const failed = sent.filter((outcome) => outcome.status === "rejected").length;
    if (failed > 0) {
      throw new Error(`The backfill tick could not send ${failed} of ${running.length} runs`);
    }
  };
}
