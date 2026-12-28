import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type {
  OnlineEvaluationBudgetCheck,
  OnlineEvaluationBudgetStop,
} from "@langwatch/gateway-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { nowEpochMs } from "@langwatch/time";

import type { EvaluationProviderSpend } from "../../../channels/evaluation.channels.ts";
import { spendDayOf, stopEndOf } from "../../../rules/online-evaluation-budget.rules.ts";
import type { EvaluationLifecycleService } from "../../../services/evaluation-lifecycle.service.ts";
import type { EvaluationEditorFlagService } from "./evaluation-editor-flag.service.ts";

/** How many recorded stops one process remembers; a forgotten one is sent again and absorbed. */
const STOPS_REMEMBERED = 5_000;

type BudgetedMonitor = Pick<
  MonitorWithEvaluator,
  "id" | "dailyCapUsd" | "updatedAt" | "cappedUntil" | "executionMode"
>;

export type OnlineEvaluationBudgetAnswer =
  | Readonly<{ kind: "may_run" }>
  | Readonly<{ kind: "stopped"; stop: OnlineEvaluationBudgetStop }>;

const MAY_RUN: OnlineEvaluationBudgetAnswer = { kind: "may_run" };

type OnlineEvaluationBudgetDeps = Readonly<{
  budgets: Pick<EvaluationProviderSpend, "checkOnlineEvaluationBudget">;
  lifecycle: Pick<EvaluationLifecycleService, "onlineEvaluationCapped" | "onlineEvaluationResumed">;
  editorFlag: Pick<EvaluationEditorFlagService, "isOn">;
  logger?: Logger;
}>;

/**
 * Behind release_online_evaluations_editor, asks the gateway's budgets before a judge call and
 * records a stop and its end. A gateway that cannot answer lets the run through. ADR-275.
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

  /**
   * A guardrail is charged for its calls and never stopped. An evaluation that no limit can stop,
   * with the editor off, no model to call or the guardrail mode, ends the mark it still carries.
   */
  async check({
    data,
    monitor,
    model,
    otherModels = [],
    asksEveryBudget = true,
    callsModel = true,
    isHistorical = false,
  }: {
    data: Pick<ExecuteEvaluationCommandData, "tenantId" | "isGuardrail">;
    monitor: BudgetedMonitor;
    /** The provider-prefixed model the judge calls, when its settings name one. */
    model?: string | undefined;
    /** More models the same unit of work calls; the budgets of each must have room. */
    otherModels?: readonly string[];
    /** False when the judge's model is left out: such a check never ends a stop. */
    asksEveryBudget?: boolean;
    /** False for a check that costs nothing, which no limit stops. */
    callsModel?: boolean;
    /** A run of an earlier evaluator version: it can be stopped, and leaves the mark as it is. */
    isHistorical?: boolean;
  }): Promise<OnlineEvaluationBudgetAnswer> {
    const projectId = data.tenantId;
    // A guardrail call to an evaluation that also judges arriving traces says nothing of its stop.
    if (data.isGuardrail && monitor.executionMode !== "AS_GUARDRAIL") return MAY_RUN;
    if (data.isGuardrail || !callsModel || !(await this.deps.editorFlag.isOn(projectId))) {
      if (isMarked(monitor) && !isHistorical) await this.endStop({ projectId, monitor });
      return MAY_RUN;
    }
    const models = [...new Set([...otherModels, model])];
    let answer = await this.askForEach({ projectId, monitor, models });
    let isSooner = false;
    if (asksEveryBudget && !isHistorical && endsBeforeMark({ answer, monitor })) {
      // The reading may be older than the mark, so only one taken now ends or shortens it.
      answer = await this.askForEach({ projectId, monitor, models, isFresh: true });
      isSooner = endsBeforeMark({ answer, monitor });
    }
    if (answer.decision !== "stop") {
      if (isSooner) await this.endStop({ projectId, monitor });
      return MAY_RUN;
    }
    if (!isHistorical) await this.recordStop({ projectId, monitor, stop: answer.stop, isSooner });
    return { kind: "stopped", stop: answer.stop };
  }

  /** The stop that lasts longest; an allow only when every model's budgets were read. */
  private async askForEach({
    models,
    ...asked
  }: {
    projectId: string;
    monitor: BudgetedMonitor;
    models: readonly (string | undefined)[];
    isFresh?: boolean;
  }): Promise<OnlineEvaluationBudgetCheck> {
    let stop: OnlineEvaluationBudgetStop | undefined;
    let isPartial = false;
    for (const model of models) {
      const next = await this.ask({ ...asked, model });
      if (next.decision === "unreadable") isPartial = true;
      if (next.decision !== "stop") continue;
      if (next.isPartial) isPartial = true;
      if (!stop || stopEndOf(next.stop) > stopEndOf(stop)) stop = next.stop;
    }
    if (stop) return { decision: "stop", stop, ...(isPartial ? { isPartial: true } : {}) };
    return { decision: isPartial ? "unreadable" : "allow" };
  }

  private async ask({
    projectId,
    monitor,
    model,
    isFresh,
  }: {
    projectId: string;
    monitor: BudgetedMonitor;
    model: string | undefined;
    isFresh?: boolean;
  }): Promise<OnlineEvaluationBudgetCheck> {
    try {
      return await this.deps.budgets.checkOnlineEvaluationBudget({
        projectId,
        onlineEvaluationId: monitor.id,
        dailyCapUsd: monitor.dailyCapUsd ?? null,
        model,
        ...(isFresh ? { isFresh } : {}),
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
   * One fact per evaluation, UTC day, limit, revision and minute while the evaluation is not
   * marked, and one that takes over a mark that ends later. The event's own key absorbs another
   * process's. Never throws: the run stays skipped either way.
   */
  private async recordStop({
    projectId,
    monitor,
    stop,
    isSooner,
  }: {
    projectId: string;
    monitor: BudgetedMonitor;
    stop: OnlineEvaluationBudgetStop;
    /** Whether a reading taken now ends before the mark, which it then replaces. */
    isSooner: boolean;
  }): Promise<void> {
    const now = nowEpochMs();
    const { day } = spendDayOf(now);
    const { budget, limitUsd } = stop;
    const monitorRevision = monitor.updatedAt.getTime();
    const budgetId = budget.kind === "budget" ? budget.id : "";
    const resumesAt = markEndOf(stop);
    const markedUntil = monitor.cappedUntil?.getTime() ?? 0;
    if (markedUntil >= resumesAt && !isSooner) return;
    const replaced = isSooner ? { replacesUntil: markedUntil } : {};
    const minute = Math.floor(now / 60_000);
    const stopped = [projectId, monitor.id, day, budgetId, limitUsd, monitorRevision, minute];
    const key = [...stopped, replaced.replacesUntil ?? ""].join(":");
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
        resumesAt,
        ...replaced,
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

  /** Raising a budget changes no monitor, so its mark is ended here. */
  private async endStop({
    projectId,
    monitor,
  }: {
    projectId: string;
    monitor: BudgetedMonitor;
  }): Promise<void> {
    const cappedUntil = monitor.cappedUntil?.getTime() ?? 0;
    const monitorRevision = monitor.updatedAt.getTime();
    try {
      await this.deps.lifecycle.onlineEvaluationResumed({
        occurredAt: nowEpochMs(),
        projectId,
        monitorId: monitor.id,
        monitorRevision,
        cappedUntil,
      });
    } catch (error) {
      this.logger.warn(
        { projectId, monitorId: monitor.id, error },
        "The end of the online evaluation's stop was not recorded; a later run records it",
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

function isMarked({ cappedUntil }: BudgetedMonitor): boolean {
  return (cappedUntil?.getTime() ?? 0) > nowEpochMs();
}

/** When a stop's mark ends: a budget that never resets by itself is marked a day at a time. */
function markEndOf({ resumesAt }: OnlineEvaluationBudgetStop): number {
  return resumesAt ?? spendDayOf(nowEpochMs()).endsAt;
}

/** Whether the budgets let the evaluation run again before its mark says. */
function endsBeforeMark({
  answer,
  monitor,
}: {
  answer: OnlineEvaluationBudgetCheck;
  monitor: BudgetedMonitor;
}): boolean {
  if (!isMarked(monitor) || answer.decision === "unreadable") return false;
  if (answer.decision === "allow") return true;
  if (answer.isPartial) return false;
  return markEndOf(answer.stop) < (monitor.cappedUntil?.getTime() ?? 0);
}
