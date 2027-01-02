/**
 * What a run says when LangWatch's judge refused the call. At the $1 limit the words depend on
 * the organization's plan (ADR-174 decision 19).
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import type { Plan } from "@langwatch/entitlement-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import type { InstantEvalJudgeRefusalCode } from "@langwatch/instant-eval-judge-contract";
import { createLogger } from "@langwatch/observability";

import { instantEvalRefusalResultOf } from "../../../rules/instant-eval-judge-result.rules.ts";

const logger = createLogger("langwatch:evaluation:judging");

/** The one plan fact a $1 refusal reads; EntitlementApi answers it. */
export type EvaluationPlanReader = Readonly<{
  getActivePlan: (input: { organizationId: string }) => Promise<Pick<Plan, "free">>;
}>;

type EvaluationJudgeRefusalDeps = Readonly<{
  /** Read only on a $1 refusal; absent, the free words stand. */
  plans?: EvaluationPlanReader | undefined;
}>;

export class EvaluationJudgeRefusalService {
  static create(deps: EvaluationJudgeRefusalDeps): EvaluationJudgeRefusalService {
    return new EvaluationJudgeRefusalService(deps);
  }

  private constructor(private readonly deps: EvaluationJudgeRefusalDeps) {}

  /**
   * Whether the organization refused at the $1 limit pays, so its words never offer an upgrade
   * (ADR-174 decision 19). A plan that cannot be read counts as paying for the same reason.
   */
  async resultOf({
    answer: { code, message, monthlyMaximumUsd },
    projectId,
    organizationOf,
  }: {
    answer: Readonly<{
      code: InstantEvalJudgeRefusalCode;
      message: string;
      monthlyMaximumUsd?: number;
    }>;
    projectId: string;
    organizationOf: () => Promise<string | undefined>;
  }): Promise<SingleEvaluationResult> {
    const isPaying =
      code === "instant_eval_free_budget_exhausted" &&
      monthlyMaximumUsd === undefined &&
      (await this.isPaying({ projectId, organizationOf }));
    return instantEvalRefusalResultOf({ code, message, isPaying, monthlyMaximumUsd });
  }

  private async isPaying({
    projectId,
    organizationOf,
  }: {
    projectId: string;
    organizationOf: () => Promise<string | undefined>;
  }): Promise<boolean> {
    const { plans } = this.deps;
    if (!plans) return false;
    try {
      const organizationId = await organizationOf();
      if (!organizationId) return true;
      return !(await plans.getActivePlan({ organizationId })).free;
    } catch (error) {
      logger.warn(
        { projectId, error },
        "the plan of an organization at its Instant Evals limit could not be read",
      );
      return true;
    }
  }
}
