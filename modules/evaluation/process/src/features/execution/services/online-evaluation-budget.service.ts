import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type {
  OnlineEvaluationBudgetCheck,
  OnlineEvaluationBudgetStop,
} from "@langwatch/gateway-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { nowEpochMs } from "@langwatch/time";

import type { EvaluationProviderSpend } from "../../../channels/evaluation.channels.ts";
import { spendDayOf } from "../../../rules/online-evaluation-budget.rules.ts";
import type { EvaluationLifecycleService } from "../../../services/evaluation-lifecycle.service.ts";
import type { EvaluationEditorFlagService } from "./evaluation-editor-flag.service.ts";

/** How many recorded stops one process remembers; a forgotten one is sent again and absorbed. */
const STOPS_REMEMBERED = 5_000;

type BudgetedMonitor = Pick<MonitorWithEvaluator, "id" | "dailyCapUsd" | "updatedAt">;

export type OnlineEvaluationBudgetAnswer =
  | Readonly<{ kind: "may_run" }>
  | Readonly<{ kind: "stopped"; stop: OnlineEvaluationBudgetStop }>;

const MAY_RUN: OnlineEvaluationBudgetAnswer = { kind: "may_run" };

type OnlineEvaluationBudgetDeps = Readonly<{
  budgets: Pick<EvaluationProviderSpend, "checkOnlineEvaluationBudget">;
  lifecycle: Pick<EvaluationLifecycleService, "onlineEvaluationCapped">;
  editorFlag: Pick<EvaluationEditorFlagService, "isOn">;
  logger?: Logger;
}>;

/**
 * Behind release_online_evaluations_editor, asks the gateway's budgets before a judge call and
 * records the first stop. A gateway that cannot answer lets the run through. ADR-275.
 * Spec: modules/evaluation/specs/online-evaluation-budgets.feature
 */
export class OnlineEvaluationBudgetService {
  readonly #recorded = new Set<string>();

  static create(deps: OnlineEvaluationBudgetDeps): OnlineEvaluationBudgetService {
    return new OnlineEvaluationBudgetService(
      deps,
      deps.logger ?? createLogger("langwatch:evaluation:online-evaluation-budget"),
    );
  }

  private constructor(
    private readonly deps: OnlineEvaluationBudgetDeps,
    private readonly logger: Logger,
  ) {}

  /** A guardrail is charged for its calls and never stopped. */
  async check({
    data,
    monitor,
    model,
  }: {
    data: Pick<ExecuteEvaluationCommandData, "tenantId" | "isGuardrail">;
    monitor: BudgetedMonitor;
    /** The provider-prefixed model the judge calls, when its settings name one. */
    model?: string | undefined;
  }): Promise<OnlineEvaluationBudgetAnswer> {
    if (data.isGuardrail) return MAY_RUN;
    if (!(await this.deps.editorFlag.isOn(data.tenantId))) return MAY_RUN;
    const answer = await this.ask({ projectId: data.tenantId, monitor, model });
    if (answer.decision !== "stop") return MAY_RUN;
    await this.recordStop({ projectId: data.tenantId, monitor, stop: answer.stop });
    return { kind: "stopped", stop: answer.stop };
  }

  private async ask({
    projectId,
    monitor,
    model,
  }: {
    projectId: string;
    monitor: BudgetedMonitor;
    model: string | undefined;
  }): Promise<OnlineEvaluationBudgetCheck> {
    try {
      return await this.deps.budgets.checkOnlineEvaluationBudget({
        projectId,
        onlineEvaluationId: monitor.id,
        dailyCapUsd: monitor.dailyCapUsd ?? null,
        model,
      });
    } catch (error) {
      this.logger.warn(
        { projectId, monitorId: monitor.id, error },
        "The online evaluation's budgets could not be asked; the run goes ahead",
      );
      return { decision: "unreadable" };
    }
  }

  /**
   * One fact per evaluation, UTC day, limit and revision: this process sends it once and the
   * event's own key absorbs another's. Never throws: the run stays skipped either way.
   */
  private async recordStop({
    projectId,
    monitor,
    stop,
  }: {
    projectId: string;
    monitor: BudgetedMonitor;
    stop: OnlineEvaluationBudgetStop;
  }): Promise<void> {
    const now = nowEpochMs();
    const { day, endsAt } = spendDayOf(now);
    const { budget, limitUsd } = stop;
    const monitorRevision = monitor.updatedAt.getTime();
    const budgetId = budget.kind === "budget" ? budget.id : "";
    const key = [projectId, monitor.id, day, budgetId, limitUsd, monitorRevision].join(":");
    if (this.#recorded.has(key)) return;
    this.remember(key);
    this.logger.info(
      { projectId, monitorId: monitor.id, day, budgetId, limitUsd },
      "An online evaluation was stopped by its budget",
    );
    try {
      await this.deps.lifecycle.onlineEvaluationCapped({
        occurredAt: now,
        projectId,
        monitorId: monitor.id,
        day,
        capUsd: limitUsd,
        monitorRevision,
        spentUsd: stop.spentUsd,
        // Each trace asks again, so a mark past today would outlast a budget raised sooner.
        resumesAt: Math.min(stop.resumesAt ?? endsAt, endsAt),
        ...(budget.kind === "budget" ? { budget: { id: budget.id, name: budget.name } } : {}),
      });
    } catch (error) {
      this.#recorded.delete(key);
      this.logger.warn(
        { projectId, monitorId: monitor.id, error },
        "The online evaluation's stop was not recorded; the next stopped run records it",
      );
    }
  }

  private remember(key: string): void {
    this.#recorded.add(key);
    const [oldest] = this.#recorded;
    if (this.#recorded.size > STOPS_REMEMBERED && oldest !== undefined) {
      this.#recorded.delete(oldest);
    }
  }
}
