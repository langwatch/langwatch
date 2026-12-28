import {
  EVALUATION_PII_MONTHLY_MAXIMUM_SKIP_REASON,
  isEvaluationAttemptFailedEvent,
  isEvaluationReportedEvent,
  type EvaluationCost,
  type EvaluationProcessingEvent,
  type EvaluationReportedEvent,
  type ExecuteEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import type { OnlineEvaluationBudgetCheck } from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";
import { nowEpochMs } from "@langwatch/time";

import type { EvaluationProviderSpend } from "../../../channels/evaluation.channels.ts";
import type {
  BackfillKey,
  BackfillOutcome,
  BackfillRecord,
  EvaluationBackfillRepository,
} from "../../../repositories/evaluation-backfill.repository.ts";
import {
  BACKFILL_ENDED_SKIP,
  BACKFILL_MAX_ERROR_STREAK,
  backfillInFlight,
} from "../../../rules/evaluation-backfill.rules.ts";
import { costUsdColumn } from "../../../rules/evaluation-result-columns.rules.ts";
import { failureReasonTextOf } from "../../../rules/online-evaluation-results.rules.ts";

const logger = createLogger("langwatch:evaluation:backfill-progress");

/** How a backfill names the monthly maximum that stopped it, as it names a budget. */
const PII_MAXIMUM_NAME = "Monthly maximum for PII checks";

const OUTCOMES = {
  processed: "judged",
  skipped: "skipped",
  error: "failed",
  in_progress: "skipped",
  scheduled: "skipped",
} as const satisfies Record<string, BackfillOutcome>;

/** A backfill that read everything still judges a sent trace that reaches the judge late. */
function judgesWhatItSent(row: BackfillRecord | undefined): row is BackfillRecord {
  return row?.status === "running" || row?.status === "done";
}

type EvaluationBackfillProgressDeps = Readonly<{
  backfills: Pick<EvaluationBackfillRepository, "find" | "settle" | "addSpend" | "end">;
  budgets: Pick<EvaluationProviderSpend, "checkOnlineEvaluationBudget">;
}>;

/**
 * Asked around each backfilled trace's judge call: whether its backfill may still spend, and what
 * the call came to. ADR-277.
 * @see modules/evaluation/specs/online-evaluation-backfill.feature
 */
export class EvaluationBackfillProgressService {
  static create(deps: EvaluationBackfillProgressDeps): EvaluationBackfillProgressService {
    return new EvaluationBackfillProgressService(deps);
  }

  private constructor(private readonly deps: EvaluationBackfillProgressDeps) {}

  /** Whether the trace may be judged: its backfill was not stopped and has amount left. */
  async admits(data: ExecuteEvaluationCommandData): Promise<boolean> {
    if (!data.backfill) return true;
    const key: BackfillKey = { projectId: data.tenantId, id: data.backfill.id };
    const [row] = await this.deps.backfills.find(key);
    if (!judgesWhatItSent(row)) return false;
    if (row.limitUsd === null || row.spentUsd < row.limitUsd) return true;
    return this.stop({ key, reason: "amount" });
  }

  /** Whether the budgets over the judge call allow it; a spent blocking one ends the backfill. */
  async affords({
    data,
    model,
  }: {
    data: ExecuteEvaluationCommandData;
    /** The provider-prefixed model the judge calls, when its settings name one. */
    model: string | undefined;
  }): Promise<boolean> {
    if (!data.backfill) return true;
    const key: BackfillKey = { projectId: data.tenantId, id: data.backfill.id };
    const [row] = await this.deps.backfills.find(key);
    if (!judgesWhatItSent(row)) return false;
    // Without an amount the evaluation pays no judge, so no budget applies.
    if (row.limitUsd === null) return true;
    const check = await this.budgetOf({ row, model });
    if (check.decision !== "stop") return true;
    // The reading may be older than a raise, and this stop is final, so it is read again now.
    const latest = await this.budgetOf({ row, model, isFresh: true });
    if (latest.decision !== "stop") return true;
    const { budget } = latest.stop;
    return this.stop({
      key,
      reason: "budget",
      ...(budget.kind === "budget" ? { detail: budget.name } : {}),
    });
  }

  /** Budgets only, never the daily cap; one that cannot be read stops nothing, as live. */
  private async budgetOf({
    row,
    model,
    isFresh,
  }: {
    row: BackfillRecord;
    model: string | undefined;
    isFresh?: boolean;
  }): Promise<OnlineEvaluationBudgetCheck> {
    try {
      return await this.deps.budgets.checkOnlineEvaluationBudget({
        projectId: row.projectId,
        onlineEvaluationId: row.monitorId,
        dailyCapUsd: null,
        model,
        ...(isFresh ? { isFresh } : {}),
      });
    } catch (error) {
      logger.warn(
        { projectId: row.projectId, error },
        "A backfill's budgets could not be read; the trace is judged",
      );
      return { decision: "unreadable" };
    }
  }

  /**
   * Counts a paid judge call that left no result carrying its cost, so the amount still sees it.
   * A spend that cannot be written is logged: the run goes on to say why it left no result.
   */
  async addUnrecordedSpend({
    data,
    cost,
  }: {
    data: ExecuteEvaluationCommandData;
    cost: EvaluationCost | undefined;
  }): Promise<void> {
    const { costUsd } = costUsdColumn(cost);
    if (!data.backfill || !costUsd) return;
    const key: BackfillKey = { projectId: data.tenantId, id: data.backfill.id };
    try {
      await this.deps.backfills.addSpend({ ...key, costUsd, nowMs: nowEpochMs() });
    } catch (error) {
      logger.error(
        { ...key, costUsd, error },
        "A judge call's cost could not be added to its backfill",
      );
    }
  }

  /** Counts how a trace ended; one that is retried later has not ended. */
  async settle({
    data,
    events,
  }: {
    data: ExecuteEvaluationCommandData;
    events: readonly EvaluationProcessingEvent[];
  }): Promise<void> {
    if (!data.backfill) return;
    const reported = events.find(isEvaluationReportedEvent);
    if (!reported && events.some(isEvaluationAttemptFailedEvent)) return;
    const key: BackfillKey = { projectId: data.tenantId, id: data.backfill.id };
    if (await this.isDropped({ key, reported })) return;
    const [row] = await this.deps.backfills.settle({
      ...key,
      outcome: reported ? OUTCOMES[reported.data.status] : "skipped",
      costUsd: reported?.data.costUsd ?? 0,
      nowMs: nowEpochMs(),
    });
    if (!judgesWhatItSent(row)) return;
    // A done backfill whose last trace settled has nothing left to stop.
    if (row.status === "done" && backfillInFlight(row) <= 0) return;
    if (row.errorStreak >= BACKFILL_MAX_ERROR_STREAK) {
      const detail = failureReasonTextOf(reported?.data.error ?? "");
      await this.stop({ key, reason: "errors", ...(detail ? { detail } : {}) });
    } else if (reported?.data.reason === EVALUATION_PII_MONTHLY_MAXIMUM_SKIP_REASON) {
      await this.stop({ key, reason: "budget", detail: PII_MAXIMUM_NAME });
    } else if (row.limitUsd !== null && row.spentUsd >= row.limitUsd) {
      await this.stop({ key, reason: "amount" });
    }
  }

  /** Whether the trace was dropped, as its backfill ended before it: it counts as nothing. */
  private async isDropped({
    key,
    reported,
  }: {
    key: BackfillKey;
    reported: EvaluationReportedEvent | undefined;
  }): Promise<boolean> {
    if (reported) return reported.data.reason === BACKFILL_ENDED_SKIP.reason;
    const [row] = await this.deps.backfills.find(key);
    return !judgesWhatItSent(row);
  }

  private async stop({
    key,
    reason,
    detail,
  }: {
    key: BackfillKey;
    reason: "amount" | "budget" | "errors";
    detail?: string;
  }): Promise<false> {
    await this.deps.backfills.end({
      ...key,
      status: "stopped",
      reason,
      ...(detail === undefined ? {} : { detail }),
      stopsDone: true,
      nowMs: nowEpochMs(),
    });
    logger.info({ ...key, reason }, "A backfill stopped");
    return false;
  }
}
