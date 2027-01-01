import type { RunOnlineEvaluationDailyChecksCommandData } from "./evaluation-daily-check.process.ts";

export type DailyCheckTickDeps = Readonly<{
  /** The evaluations whose checks of the day are due and not done. */
  findDue: (input: {
    nowMs: number;
  }) => Promise<readonly Readonly<{ projectId: string; monitorId: string; day: string }>[]>;
  /** Sends one evaluation's run; the evaluation and the tick key it. */
  sendRun: (data: RunOnlineEvaluationDailyChecksCommandData) => Promise<void>;
}>;

/** One run per due evaluation; a send that fails throws, so the outbox retries. */
export function runDailyCheckTick(
  deps: DailyCheckTickDeps,
): (payload: { scheduledFor: number }) => Promise<void> {
  return async ({ scheduledFor }): Promise<void> => {
    const due = await deps.findDue({ nowMs: scheduledFor });
    let failed = 0;
    for (const { projectId, monitorId, day } of due) {
      try {
        await deps.sendRun({
          tenantId: projectId,
          monitorId,
          day,
          tickAt: scheduledFor,
          occurredAt: scheduledFor,
        });
      } catch {
        failed += 1;
      }
    }
    if (failed > 0) {
      throw new Error(`The daily check tick could not send ${failed} of ${due.length} runs`);
    }
  };
}
