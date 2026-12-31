import {
  OnlineEvaluationBacktestTopicsUnsupportedError,
  onlineEvaluationTraceBacktestInputSchema,
  type OnlineEvaluationTraceBacktestInput,
  type OnlineEvaluationTraceBacktestResult,
} from "@langwatch/evaluation-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import { backtestTallyOf } from "../../../rules/evaluation-backtest.rules.ts";
import { isTopicClusteringEngine } from "../../../rules/evaluation-topic-clustering.rules.ts";
import type { EvaluationDraftTestService } from "./evaluation-draft-test.service.ts";
import type { EvaluationStoredVerdictService } from "./evaluation-stored-verdict.service.ts";

type EvaluationTraceBacktestDeps = Readonly<{
  tests: Pick<EvaluationDraftTestService, "judgeWindow" | "startDeadline">;
  /** The saved evaluation's own verdicts, set beside the draft's. */
  stored: Pick<EvaluationStoredVerdictService, "savedEvaluation" | "compared">;
  /** Whether the member holds `cost:view`, through the same protections trace reads use. */
  traces: Pick<TraceApi, "resolveViewerProtections">;
}>;

/**
 * Runs an unsaved online evaluation on the latest past traces its query matched over a window,
 * through Test it's read and run path, each beside the saved evaluation's current version's own.
 * Nothing is reported; priced calls are EVALUATION_TEST cost rows (ADR-244).
 * @see modules/evaluation/specs/online-evaluation-backtest.feature
 */
export class EvaluationTraceBacktestService {
  static create(deps: EvaluationTraceBacktestDeps): EvaluationTraceBacktestService {
    return new EvaluationTraceBacktestService(deps);
  }

  private constructor(private readonly deps: EvaluationTraceBacktestDeps) {}

  async backtest({
    input: raw,
    by,
  }: {
    input: OnlineEvaluationTraceBacktestInput;
    by: Readonly<{ id: string }>;
  }): Promise<OnlineEvaluationTraceBacktestResult> {
    const { projectId, draft, window, limit, traceIds, conversationIds, monitorId } =
      onlineEvaluationTraceBacktestInputSchema.parse(raw);
    if (draft.level === "batch" && isTopicClusteringEngine(draft.engine)) {
      throw new OnlineEvaluationBacktestTopicsUnsupportedError();
    }
    // Read before any call is paid for and inside the test's deadline, so a failed or slow read
    // costs nothing.
    const { signal, bounded } = this.deps.tests.startDeadline();
    const [protections, saved] = await bounded(
      Promise.all([
        this.deps.traces.resolveViewerProtections({ projectId, userId: by.id }),
        this.deps.stored.savedEvaluation({ projectId, monitorId }),
      ]),
    );
    const judged = await this.deps.tests.judgeWindow({
      projectId,
      draft,
      window,
      limit,
      ...(traceIds === undefined ? {} : { traceIds }),
      ...(conversationIds === undefined ? {} : { conversationIds }),
      by,
      signal,
    });
    const rows = await this.deps.stored.compared({ saved, draft, traces: judged.traces });
    const canSeeCosts = protections.canSeeCosts === true;
    return {
      window: judged.window,
      rows: canSeeCosts ? rows : rows.map((row) => ({ ...row, costUsd: null })),
      hasMore: judged.hasMore,
      agreement: backtestTallyOf(rows.map((row) => row.agrees)),
      totalCostUsd: canSeeCosts ? judged.totalCostUsd : null,
      hasLateCosts: judged.hasLateCosts,
    };
  }
}
