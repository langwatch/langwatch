import {
  type OnlineEvaluationTestInput,
  OnlineEvaluationTestBudgetSpentError,
} from "@langwatch/evaluation-contract";
import type { OnlineEvaluationBudgetCheck } from "@langwatch/gateway-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { Temporal } from "@langwatch/time";

import type { EvaluationProviderSpend } from "../../../channels/evaluation.channels.ts";
import { isQueryEngine } from "../../../rules/evaluation-deterministic.rules.ts";
import { checkCallsNoModel, judgeModelOf } from "../../../rules/online-evaluation-budget.rules.ts";
import { DRAFT_MONITOR_ID } from "./evaluation-verdict-run.service.ts";

type EvaluationDraftBudgetDeps = Readonly<{
  budgets: Pick<EvaluationProviderSpend, "checkOnlineEvaluationBudget">;
  logger?: Pick<Logger, "warn">;
}>;

/**
 * Asks the project's blocking budgets before a draft's calls, as an online run does before its
 * own. A draft has no daily cap. A gateway that cannot answer lets the calls through. ADR-275.
 */
export class EvaluationDraftBudgetService {
  static create(deps: EvaluationDraftBudgetDeps): EvaluationDraftBudgetService {
    return new EvaluationDraftBudgetService(
      deps.budgets,
      deps.logger ?? createLogger("langwatch:evaluation:draft-budget"),
    );
  }

  private constructor(
    private readonly budgets: EvaluationDraftBudgetDeps["budgets"],
    private readonly logger: Pick<Logger, "warn">,
  ) {}

  /** Refuses, naming the budget, when one that covers the draft's calls is spent. */
  async assertNotSpent({
    projectId,
    draft,
  }: {
    projectId: string;
    draft: Pick<OnlineEvaluationTestInput["draft"], "engine" | "evaluatorType" | "settings">;
  }): Promise<void> {
    if (isQueryEngine(draft.engine) || checkCallsNoModel(draft.evaluatorType)) return;
    const answer = await this.ask({ projectId, ...judgeModelOf(draft.settings) });
    if (answer.decision !== "stop" || answer.stop.budget.kind !== "budget") return;
    const { budget, resumesAt } = answer.stop;
    throw new OnlineEvaluationTestBudgetSpentError({
      budget: budget.name,
      resumesAt:
        resumesAt === null ? null : Temporal.Instant.fromEpochMilliseconds(resumesAt).toString(),
    });
  }

  private async ask({
    projectId,
    model,
  }: {
    projectId: string;
    model?: string;
  }): Promise<OnlineEvaluationBudgetCheck> {
    try {
      return await this.budgets.checkOnlineEvaluationBudget({
        projectId,
        onlineEvaluationId: DRAFT_MONITOR_ID,
        dailyCapUsd: null,
        model,
        // The spend of the page or test just before counts, not a kept reading of a moment ago.
        isFresh: true,
      });
    } catch (error) {
      this.logger.warn(
        { projectId, error },
        "The project's budgets could not be asked; the test goes ahead",
      );
      return { decision: "unreadable" };
    }
  }
}
