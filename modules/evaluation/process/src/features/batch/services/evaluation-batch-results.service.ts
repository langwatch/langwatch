import {
  OnlineEvaluationsEditorNotEnabledError,
  type OnlineEvaluationBatches,
  type OnlineEvaluationBatchesInput,
  type OnlineEvaluationReader,
} from "@langwatch/evaluation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { nowInstant } from "@langwatch/time";
import { canReadEvaluationContent } from "@langwatch/trace-contract";

import type { EvaluationBatchWindowRepository } from "../../../repositories/evaluation-batch-window.repository.ts";
import type { OnlineEvaluationResultsRepository } from "../../../repositories/online-evaluation-results.repository.ts";
import { areBatchResultsGone } from "../../../rules/evaluation-batch-settle.rules.ts";
import {
  batchCountEndsOf,
  shownBatchStatusOf,
  type BatchItemCounts,
} from "../../../rules/evaluation-batch.rules.ts";
import type { OnlineEvaluationReaderService } from "../../../services/online-evaluation-reader.service.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";

/** A window none of whose runs has landed yet, or whose runs passed their retention. */
const NO_ITEMS: BatchItemCounts = { judged: 0, capped: 0, skipped: 0, failed: 0 };

type EvaluationBatchResultsDeps = Readonly<{
  windows: Pick<EvaluationBatchWindowRepository, "findRecent">;
  results: Pick<OnlineEvaluationResultsRepository, "findBatchCounts">;
  monitors: Pick<MonitorApi, "getById">;
  /** What the reader, a member or a key, may see of captured content. */
  readers: Pick<OnlineEvaluationReaderService, "protectionsOf">;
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

  /** Error text only for a reader who may read captured content, as the other results reads do. */
  async listBatches(
    input: OnlineEvaluationBatchesInput,
    by: OnlineEvaluationReader,
  ): Promise<OnlineEvaluationBatches> {
    const { projectId, monitorId, limit } = input;
    if (!(await this.deps.editorFlag.isOnStrictly(projectId))) {
      throw new OnlineEvaluationsEditorNotEnabledError();
    }
    await this.deps.monitors.getById({ projectId, id: monitorId });
    const windows = await this.deps.windows.findRecent({ projectId, monitorId, limit });
    const [counts, protections] = await Promise.all([
      this.deps.results.findBatchCounts({
        tenantId: projectId,
        monitorId,
        ...batchCountEndsOf(windows),
      }),
      this.deps.readers.protectionsOf({ projectId, by }),
    ]);
    const showsText = canReadEvaluationContent(protections);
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
          error: showsText ? window.error : null,
          startedAt: window.startedAtMs,
          finishedAt: window.finishedAtMs,
          ...(areBatchResultsGone({ window, counts: read, nowMs }) ? { resultsGone: true } : {}),
          ...(window.byConversation === null
            ? {}
            : { item: window.byConversation ? ("conversation" as const) : ("trace" as const) }),
        };
      }),
      ...(showsText ? {} : { contentHidden: true as const }),
    };
  }
}
