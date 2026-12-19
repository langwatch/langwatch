import {
  OnlineEvaluationsEditorNotEnabledError,
  type ExecuteEvaluationCommandData,
  type OnlineEvaluationBatches,
  type OnlineEvaluationBatchesInput,
} from "@langwatch/evaluation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";

import type { EvaluationBatchTallyRepository } from "../../../repositories/evaluation-batch-tally.repository.ts";
import type { EvaluationBatchWindowRepository } from "../../../repositories/evaluation-batch-window.repository.ts";
import {
  BATCH_TALLY_ATTEMPTS,
  BATCH_TALLY_TTL_MS,
  batchItemOutcomeOf,
  batchTallyOf,
} from "../../../rules/evaluation-batch.rules.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";

const logger = createLogger("langwatch:evaluation:batch-results");

type EvaluationBatchResultsDeps = Readonly<{
  windows: Pick<EvaluationBatchWindowRepository, "findRecent">;
  tallies: EvaluationBatchTallyRepository;
  monitors: Pick<MonitorApi, "getById">;
  editorFlag: Pick<EvaluationEditorFlagService, "isOnStrictly">;
  now?: () => number;
}>;

/**
 * A batch-level evaluation's windows as the Results tab reads them, each with how many of its
 * items were judged, and the tally each settled batch item adds to. ADR-261.
 * @see modules/evaluation/specs/online-evaluation-batch-level.feature
 */
export class EvaluationBatchResultsService {
  static create(deps: EvaluationBatchResultsDeps): EvaluationBatchResultsService {
    return new EvaluationBatchResultsService(deps);
  }

  private constructor(private readonly deps: EvaluationBatchResultsDeps) {}

  /**
   * Counts a settled batch item toward its window, trying a refused write again: the write is
   * idempotent, so the judge is never called twice for it. Never throws: the run stands.
   */
  async observe({
    data,
    monitorId,
    status,
    details,
  }: {
    data: ExecuteEvaluationCommandData;
    monitorId: string;
    status: string;
    details: string | null | undefined;
  }): Promise<void> {
    if (!data.batch) return;
    const key = { projectId: data.tenantId, monitorId, periodEndMs: data.batch.periodEndMs };
    const write = {
      ...key,
      evaluationId: data.evaluationId,
      outcome: batchItemOutcomeOf({ status, details }),
      ttlMs: BATCH_TALLY_TTL_MS,
    };
    let lastError: unknown;
    for (let attempt = 0; attempt < BATCH_TALLY_ATTEMPTS; attempt += 1) {
      try {
        await this.deps.tallies.increment(write);
        return;
      } catch (error) {
        lastError = error;
      }
    }
    logger.warn(
      { ...key, error: lastError instanceof Error ? lastError.message : String(lastError) },
      "A batch item's outcome could not be counted toward its window",
    );
  }

  async listBatches(input: OnlineEvaluationBatchesInput): Promise<OnlineEvaluationBatches> {
    const { projectId, monitorId, limit } = input;
    if (!(await this.deps.editorFlag.isOnStrictly(projectId))) {
      throw new OnlineEvaluationsEditorNotEnabledError();
    }
    await this.deps.monitors.getById({ projectId, id: monitorId });
    const windows = await this.deps.windows.findRecent({ projectId, monitorId, limit });
    const tallies = await this.deps.tallies.findTallies({
      projectId,
      monitorId,
      periodEndsMs: windows.map((window) => window.periodEndMs),
    });
    const nowMs = (this.deps.now ?? Date.now)();
    return {
      monitorId,
      batches: windows.map((window, index) => {
        const tally = batchTallyOf({ window, tally: tallies[index] ?? null, nowMs });
        return {
          periodStart: window.periodStartMs,
          periodEnd: window.periodEndMs,
          status: window.status,
          matched: window.matched,
          sent: window.sent,
          judged: tally.judged,
          capped: tally.capped,
          skipped: tally.skipped,
          failed: tally.failed,
          error: window.error,
          startedAt: window.startedAtMs,
          finishedAt: window.finishedAtMs,
        };
      }),
    };
  }
}
