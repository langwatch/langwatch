import {
  OnlineEvaluationsEditorNotEnabledError,
  type ExecuteEvaluationCommandData,
  type OnlineEvaluationBatches,
  type OnlineEvaluationBatchesInput,
} from "@langwatch/evaluation-contract";
import { type MonitorApi, readsConversationsView } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type { EvaluationBatchTallyRepository } from "../../../repositories/evaluation-batch-tally.repository.ts";
import type { EvaluationBatchWindowRepository } from "../../../repositories/evaluation-batch-window.repository.ts";
import type { OnlineEvaluationResultsRepository } from "../../../repositories/online-evaluation-results.repository.ts";
import {
  BATCH_TALLY_ATTEMPTS,
  BATCH_TALLY_TTL_MS,
  batchCountsOf,
  batchItemOutcomeOf,
} from "../../../rules/evaluation-batch.rules.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";

const logger = createLogger("langwatch:evaluation:batch-results");

type EvaluationBatchResultsDeps = Readonly<{
  windows: Pick<EvaluationBatchWindowRepository, "findRecent">;
  tallies: EvaluationBatchTallyRepository;
  results: Pick<OnlineEvaluationResultsRepository, "findBatchCounts">;
  monitors: Pick<MonitorApi, "getById">;
  editorFlag: Pick<EvaluationEditorFlagService, "isOnStrictly">;
  now?: () => number;
}>;

/**
 * A batch-level evaluation's windows as the Results tab reads them, each with how many of its
 * items were judged: counted over the runs that carry the window, the tally each settled batch
 * item adds to read only for a window none of its runs recorded. ADR-261 §7.
 * @see modules/evaluation/specs/online-evaluation-batch-level.feature
 */
export class EvaluationBatchResultsService {
  static create(deps: EvaluationBatchResultsDeps): EvaluationBatchResultsService {
    return new EvaluationBatchResultsService(deps);
  }

  private constructor(private readonly deps: EvaluationBatchResultsDeps) {}

  /**
   * Counts a settled batch item toward its window's tally, trying a refused write again: the
   * write is idempotent, so the judge is never called twice for it. Never throws: the run stands.
   */
  async observe({
    data,
    monitorId,
    status,
    reason,
  }: {
    data: ExecuteEvaluationCommandData;
    monitorId: string;
    status: string;
    reason: string | null | undefined;
  }): Promise<void> {
    if (!data.batch) return;
    const outcome = batchItemOutcomeOf({ status, reason });
    if (outcome === "pending") return;
    const key = { projectId: data.tenantId, monitorId, periodEndMs: data.batch.periodEndMs };
    const write = { ...key, evaluationId: data.evaluationId, outcome, ttlMs: BATCH_TALLY_TTL_MS };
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
    const monitor = await this.deps.monitors.getById({ projectId, id: monitorId });
    const byConversation = !!monitor.query && readsConversationsView(monitor.query);
    const windows = await this.deps.windows.findRecent({ projectId, monitorId, limit });
    const periodEndsMs = windows.map((window) => window.periodEndMs);
    const [counts, tallies] = await Promise.all([
      this.deps.results.findBatchCounts({
        tenantId: projectId,
        monitorId,
        periodEndsMs,
        byConversation,
      }),
      this.deps.tallies.findTallies({ projectId, monitorId, periodEndsMs }),
    ]);
    const nowMs = this.deps.now ? this.deps.now() : nowInstant().epochMilliseconds;
    return {
      monitorId,
      batches: windows.map((window, index) => {
        const settled = batchCountsOf({
          window,
          counts: counts[index] ?? null,
          tally: tallies[index] ?? null,
          nowMs,
        });
        return {
          periodStart: window.periodStartMs,
          periodEnd: window.periodEndMs,
          status: window.status,
          matched: window.matched,
          sent: window.sent,
          judged: settled.judged,
          capped: settled.capped,
          skipped: settled.skipped,
          failed: settled.failed,
          error: window.error,
          startedAt: window.startedAtMs,
          finishedAt: window.finishedAtMs,
        };
      }),
    };
  }
}
