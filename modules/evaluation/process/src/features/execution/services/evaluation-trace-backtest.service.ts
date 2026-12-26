import { type Authorization, internalActor } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  OnlineEvaluationBacktestTopicsUnsupportedError,
  onlineEvaluationTraceBacktestInputSchema,
  type OnlineEvaluationStoredVerdict,
  type OnlineEvaluationTraceBacktestInput,
  type OnlineEvaluationTraceBacktestResult,
  type OnlineEvaluationTraceBacktestRow,
} from "@langwatch/evaluation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import type { TraceApi } from "@langwatch/trace-contract";

import type { EvaluationRunRepository } from "../../../repositories/evaluation.repository.ts";
import type { BacktestRunHook } from "../../../rules/evaluation-backtest-run.rules.ts";
import {
  backtestTallyOf,
  isCategoryDraft,
  storedAgreementOf,
  storedVerdictsOf,
} from "../../../rules/evaluation-backtest.rules.ts";
import { isTopicClusteringEngine } from "../../../rules/evaluation-topic-clustering.rules.ts";
import type { EvaluationDraftTestService } from "./evaluation-draft-test.service.ts";

type EvaluationTraceBacktestDeps = Readonly<{
  tests: Pick<EvaluationDraftTestService, "judgeWindow" | "startDeadline">;
  runs: Pick<EvaluationRunRepository, "findTraceEvaluations">;
  /** The saved evaluation, for the evaluator version it runs now. */
  monitors: Pick<MonitorApi, "findById">;
  /** The project's own proof for the stored verdicts on traces the member's read already listed. */
  authz: Pick<AuthzApi, "authorizeInternal">;
  /** Whether the member holds `cost:view`, through the same protections trace reads use. */
  traces: Pick<TraceApi, "resolveViewerProtections">;
  logger?: Pick<Logger, "warn">;
}>;

/** The evaluation being edited, and the proof its stored verdicts are read with. */
type SavedEvaluation = Readonly<{
  authorization: Authorization;
  monitorId: string;
  version: number | null;
  since: number;
}>;

/**
 * Runs an unsaved online evaluation on the latest past traces its query matched over a window,
 * through Test it's read and run path, each beside the saved evaluation's current version's own.
 * Nothing is reported; priced calls are EVALUATION_TEST cost rows (ADR-244).
 * @see modules/evaluation/specs/online-evaluation-backtest.feature
 */
export class EvaluationTraceBacktestService {
  static create(deps: EvaluationTraceBacktestDeps): EvaluationTraceBacktestService {
    return new EvaluationTraceBacktestService(
      deps,
      deps.logger ?? createLogger("langwatch:evaluation:trace-backtest"),
    );
  }

  private constructor(
    private readonly deps: EvaluationTraceBacktestDeps,
    private readonly logger: Pick<Logger, "warn">,
  ) {}

  async backtest({
    input: raw,
    by,
    run: hook,
  }: {
    input: OnlineEvaluationTraceBacktestInput;
    by: Readonly<{ id: string }>;
    /** Set by a background run, which stores every cost and hides them on read (ADR-284). */
    run?: BacktestRunHook;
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
        this.savedEvaluation({ projectId, monitorId }),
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
      ...(hook === undefined ? {} : { hook }),
    });
    const stored = await this.storedVerdicts({
      projectId,
      saved,
      traceIds: judged.traces.map((trace) => trace.traceId),
    });
    const isCategory = isCategoryDraft(draft);
    const rows: OnlineEvaluationTraceBacktestRow[] = judged.traces.map((trace) => {
      const previous = stored.get(trace.traceId) ?? null;
      const agreement = storedAgreementOf({ trace, previous, isCategory });
      return {
        ...trace,
        previous,
        agrees: agreement === "not_compared" ? null : agreement === "agrees",
      };
    });
    const canSeeCosts = hook !== undefined || protections.canSeeCosts === true;
    return {
      window: judged.window,
      rows: canSeeCosts ? rows : rows.map((row) => ({ ...row, costUsd: null })),
      hasMore: judged.hasMore,
      agreement: backtestTallyOf(rows.map((row) => row.agrees)),
      totalCostUsd: canSeeCosts ? judged.totalCostUsd : null,
      hasLateCosts: judged.hasLateCosts,
    };
  }

  /**
   * The verdicts the saved evaluation's current version gave these traces; none for a new one.
   * The judge is already paid for, so a failed read leaves the verdicts uncompared, not lost.
   */
  private async storedVerdicts({
    projectId,
    saved,
    traceIds,
  }: {
    projectId: string;
    saved: SavedEvaluation | undefined;
    traceIds: readonly string[];
  }): Promise<Map<string, OnlineEvaluationStoredVerdict>> {
    if (saved === undefined || traceIds.length === 0) return new Map();
    const { authorization, monitorId, version, since } = saved;
    try {
      const runs = await this.deps.runs.findTraceEvaluations({
        authorization,
        traceIds,
        withoutInputs: true,
      });
      return storedVerdictsOf({ runs, monitorId, version, since });
    } catch (error) {
      this.logger.warn(
        { projectId, monitorId, error },
        "The stored verdicts could not be read; the backtest answers without comparing",
      );
      return new Map();
    }
  }

  /** The saved evaluation with the version it runs now; undefined for a new or deleted one. */
  private async savedEvaluation({
    projectId,
    monitorId,
  }: {
    projectId: string;
    monitorId: string | null;
  }): Promise<SavedEvaluation | undefined> {
    if (monitorId === null) return undefined;
    const monitor = await this.deps.monitors.findById({ id: monitorId, projectId });
    if (monitor === undefined) return undefined;
    const authorization = await this.ownProof({ projectId });
    return {
      authorization,
      monitorId,
      version: monitor.evaluator?.version ?? null,
      since: Math.max(
        monitor.evaluator?.createdAt.getTime() ?? 0,
        monitor.evaluatorSince?.getTime() ?? 0,
      ),
    };
  }

  private ownProof({ projectId }: { projectId: string }): Promise<Authorization> {
    return this.deps.authz.authorizeInternal({
      actor: internalActor("evaluation.trace-backtest"),
      projectId,
      permission: "traces:view",
      purpose: { kind: "operator", entry: "EvaluationTraceBacktestService.backtest" },
    });
  }
}
