/**
 * What every metered judge call checks before anything is sent (ADR-174 decisions 8, 14): LangWatch
 * Cloud, a project the judge has learned, and a free budget not yet spent, unless a paid model call
 * skips it (ADR-252). Spec: modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import type { Logger } from "@langwatch/observability";

import type { InstantEvalClassifierChannel } from "../channels/instant-eval-classifier.channel.ts";
import type { InstantEvalJudgePosted } from "../repositories/instant-eval-judge-hold.repository.ts";
import type { InstantEvalJudgeRepositories } from "../repositories/instant-eval-judge.repositories.ts";
import {
  instantEvalJudgeRefusalOf as refused,
  type InstantEvalJudgeRefusal,
} from "../rules/instant-eval-judge-refusal.rules.ts";
import { InstantEvalJudgeCallHoldService } from "./instant-eval-judge-call-hold.service.ts";

const PROJECT_UNKNOWN_MESSAGE =
  "Instant Evals has not learned this project yet, so it judged nothing.";
const NOT_CONFIGURED_MESSAGE =
  "Instant Evals judges only on LangWatch cloud, so this installation judged nothing.";

/**
 * A call that may go on, under the organization its project belongs to, or its refusal. A capped
 * organization's admission carries what it has spent, which its call holds against.
 */
export type InstantEvalJudgeAdmission =
  | Readonly<{
      outcome: "admitted";
      organizationId: string;
      spentNanoUsd?: bigint;
      /** The posted total read before the spend, which a capped call's holds count from. */
      posted?: InstantEvalJudgePosted | undefined;
    }>
  | InstantEvalJudgeRefusal;

type InstantEvalJudgeAdmissionDeps = Readonly<{
  repositories: Pick<InstantEvalJudgeRepositories, "projects" | "usageBilling" | "spend" | "holds">;
  classifier: InstantEvalClassifierChannel | undefined;
  isCloud: boolean;
  logger: Pick<Logger, "warn">;
}>;

export class InstantEvalJudgeAdmissionService {
  private constructor(private readonly deps: InstantEvalJudgeAdmissionDeps) {}

  static create(deps: InstantEvalJudgeAdmissionDeps): InstantEvalJudgeAdmissionService {
    return new InstantEvalJudgeAdmissionService(deps);
  }

  /** A refusal names its code and calls nothing. */
  async admit({
    projectId,
    isRouted,
    checksFreeBudget = true,
  }: {
    projectId: string;
    isRouted: boolean;
    checksFreeBudget?: boolean;
  }): Promise<InstantEvalJudgeAdmission> {
    // Off cloud nothing judges, so the project's placement is never the reason to give. A routed
    // call needs no hosted classifier key: boot checks the keys its table can reach.
    if (!this.deps.isCloud || (!this.deps.classifier && !isRouted)) {
      return refused({ code: "classifier_not_configured", message: NOT_CONFIGURED_MESSAGE });
    }
    const placement = await this.deps.repositories.projects.getPlacement({ projectId });
    if (placement.outcome === "unknown") {
      // The project catch-up teaches it: the log names the job, so the gap shows on first refusal.
      this.deps.logger.warn(
        { projectId },
        "Instant Evals judge refused a project it has not learned; retry the project:record-created-facts step in Ops",
      );
      return refused({ code: "instant_eval_project_unknown", message: PROJECT_UNKNOWN_MESSAGE });
    }

    const { organizationId } = placement;
    if (!checksFreeBudget) return { outcome: "admitted", organizationId };
    const { budget, spentNanoUsd, posted } = await InstantEvalJudgeCallHoldService.budgetOf({
      repositories: this.deps.repositories,
      organizationId,
    });
    if (budget.outcome === "exhausted") {
      return InstantEvalJudgeCallHoldService.exhausted({ spentNanoUsd });
    }
    if (budget.outcome === "uncapped") return { outcome: "admitted", organizationId };
    return { outcome: "admitted", organizationId, spentNanoUsd, posted };
  }
}
