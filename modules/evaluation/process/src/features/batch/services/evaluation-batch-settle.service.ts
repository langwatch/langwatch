import { createLogger } from "@langwatch/observability";

import type {
  BatchWindowRecord,
  EvaluationBatchWindowRepository,
} from "../../../repositories/evaluation-batch-window.repository.ts";
import type { OnlineEvaluationResultsRepository } from "../../../repositories/online-evaluation-results.repository.ts";
import {
  BATCH_REPORT_LOOKBACK_MS,
  batchWindowSettledFactOf,
  isBatchWindowSettled,
} from "../../../rules/evaluation-batch-settle.rules.ts";
import type { EvaluationLifecycleService } from "../../../services/evaluation-lifecycle.service.ts";

const logger = createLogger("langwatch:evaluation:batch-settle");

type EvaluationBatchSettleDeps = Readonly<{
  windows: Pick<EvaluationBatchWindowRepository, "findUnreported" | "markReported">;
  results: Pick<OnlineEvaluationResultsRepository, "findBatchCounts">;
  lifecycle: Pick<EvaluationLifecycleService, "batchWindowSettled">;
}>;

/**
 * Records that a finished batch window settled, once every sent item has a result or 15 minutes
 * passed, with the counts its runs read; then marks the window reported. A fact recorded before a
 * lost mark is recorded again on the next tick, and its key absorbs it. ADR-263.
 * @see modules/evaluation/specs/online-evaluation-batch-level.feature
 */
export class EvaluationBatchSettleService {
  static create(deps: EvaluationBatchSettleDeps): EvaluationBatchSettleService {
    return new EvaluationBatchSettleService(deps);
  }

  private constructor(private readonly deps: EvaluationBatchSettleDeps) {}

  /** Never throws: the clock's tick goes on, and an unrecorded window is tried on the next one. */
  async reportSettled({
    monitorIds,
    isOn,
    nowMs,
  }: {
    monitorIds: readonly string[];
    isOn: (projectId: string, monitorId: string) => Promise<boolean>;
    nowMs: number;
  }): Promise<void> {
    try {
      const windows = await this.deps.windows.findUnreported({
        monitorIds,
        finishedSinceMs: nowMs - BATCH_REPORT_LOOKBACK_MS,
      });
      const byMonitor = new Map<string, BatchWindowRecord[]>();
      for (const window of windows) {
        const key = `${window.projectId}:${window.monitorId}`;
        byMonitor.set(key, [...(byMonitor.get(key) ?? []), window]);
      }
      for (const group of byMonitor.values()) {
        await this.reportMonitor({ windows: group, isOn, nowMs });
      }
    } catch (error) {
      logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        "The batch clock could not read the windows to record as settled",
      );
    }
  }

  private async reportMonitor({
    windows,
    isOn,
    nowMs,
  }: {
    windows: readonly BatchWindowRecord[];
    isOn: (projectId: string, monitorId: string) => Promise<boolean>;
    nowMs: number;
  }): Promise<void> {
    const [first] = windows;
    if (!first || !(await isOn(first.projectId, first.monitorId))) return;
    const key = { projectId: first.projectId, monitorId: first.monitorId };
    try {
      const counts = await this.deps.results.findBatchCounts({
        tenantId: key.projectId,
        monitorId: key.monitorId,
        periodEndsMs: windows.map((window) => window.periodEndMs),
      });
      for (const [index, window] of windows.entries()) {
        const read = counts[index] ?? null;
        if (!isBatchWindowSettled({ window, counts: read, nowMs })) continue;
        await this.deps.lifecycle.batchWindowSettled(
          batchWindowSettledFactOf({ window, counts: read, nowMs }),
        );
        await this.deps.windows.markReported({ ...key, periodEndMs: window.periodEndMs, nowMs });
      }
    } catch (error) {
      logger.warn(
        { ...key, error: error instanceof Error ? error.message : String(error) },
        "A settled batch window could not be recorded; the next tick tries again",
      );
    }
  }
}
