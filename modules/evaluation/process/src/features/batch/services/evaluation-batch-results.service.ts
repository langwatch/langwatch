import {
  OnlineEvaluationsEditorNotEnabledError,
  type OnlineEvaluationBatches,
  type OnlineEvaluationBatchesInput,
} from "@langwatch/evaluation-contract";
import { type MonitorApi, readsConversationsView } from "@langwatch/monitor-contract";
import { nowInstant } from "@langwatch/time";

import type { EvaluationBatchWindowRepository } from "../../../repositories/evaluation-batch-window.repository.ts";
import type { OnlineEvaluationResultsRepository } from "../../../repositories/online-evaluation-results.repository.ts";
import { areBatchResultsGone } from "../../../rules/evaluation-batch-settle.rules.ts";
import { shownBatchStatusOf, type BatchItemCounts } from "../../../rules/evaluation-batch.rules.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";

/** A window none of whose runs has landed yet, or whose runs passed their retention. */
const NO_ITEMS: BatchItemCounts = { judged: 0, capped: 0, skipped: 0, failed: 0 };

type EvaluationBatchResultsDeps = Readonly<{
  windows: Pick<EvaluationBatchWindowRepository, "findRecent">;
  results: Pick<OnlineEvaluationResultsRepository, "findBatchCounts">;
  monitors: Pick<MonitorApi, "getById">;
  editorFlag: Pick<EvaluationEditorFlagService, "isOnStrictly">;
  now?: () => number;
}>;

/**
 * A batch-level evaluation's windows as the Results tab reads them, each with how many of its
 * items were judged, counted over the runs that carry the window. ADR-261 §7.
 * @see modules/evaluation/specs/online-evaluation-batch-level.feature
 */
export class EvaluationBatchResultsService {
  static create(deps: EvaluationBatchResultsDeps): EvaluationBatchResultsService {
    return new EvaluationBatchResultsService(deps);
  }

  private constructor(private readonly deps: EvaluationBatchResultsDeps) {}

  async listBatches(input: OnlineEvaluationBatchesInput): Promise<OnlineEvaluationBatches> {
    const { projectId, monitorId, limit } = input;
    if (!(await this.deps.editorFlag.isOnStrictly(projectId))) {
      throw new OnlineEvaluationsEditorNotEnabledError();
    }
    const monitor = await this.deps.monitors.getById({ projectId, id: monitorId });
    const byConversation = !!monitor.query && readsConversationsView(monitor.query);
    const windows = await this.deps.windows.findRecent({ projectId, monitorId, limit });
    const periodEndsMs = windows.map((window) => window.periodEndMs);
    const counts = await this.deps.results.findBatchCounts({
      tenantId: projectId,
      monitorId,
      periodEndsMs,
      byConversation,
    });
    const nowMs = this.deps.now?.() ?? nowInstant().epochMilliseconds;
    return {
      monitorId,
      batches: windows.map((window, index) => {
        const read = counts[index] ?? null;
        const settled = read ?? NO_ITEMS;
        return {
          periodStart: window.periodStartMs,
          periodEnd: window.periodEndMs,
          status: shownBatchStatusOf(window.status),
          matched: window.matched,
          sent: window.sent,
          judged: settled.judged,
          capped: settled.capped,
          skipped: settled.skipped,
          failed: settled.failed,
          error: window.error,
          startedAt: window.startedAtMs,
          finishedAt: window.finishedAtMs,
          ...(areBatchResultsGone({ window, counts: read, nowMs }) ? { resultsGone: true } : {}),
        };
      }),
    };
  }
}
