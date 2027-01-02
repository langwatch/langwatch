/**
 * What every metered judge call checks before anything is sent (ADR-174 decisions 8, 14): LangWatch
 * Cloud, a learned project, the organization's hosted model switches, and a free budget not yet
 * spent, unless a paid model call skips it (ADR-252). Spec: instant-eval-judge-model.feature
 */

import {
  INSTANT_EVAL_HOSTED_CLASSIFIER_ONLY_MESSAGE,
  INSTANT_EVAL_HOSTED_DISABLED_MESSAGE,
} from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";

import type { InstantEvalClassifierChannel } from "../channels/instant-eval-classifier.channel.ts";
import type { InstantEvalJudgeRepositories } from "../repositories/instant-eval-judge.repositories.ts";
import {
  instantEvalJudgeRefusalOf as refused,
  type InstantEvalJudgeAdmission,
  type InstantEvalJudgeRefusal,
} from "../rules/instant-eval-judge-refusal.rules.ts";
import { InstantEvalJudgeCallHoldService } from "./instant-eval-judge-call-hold.service.ts";
import type {
  InstantEvalHostedReach,
  InstantEvalJudgeHostedSwitchService,
} from "./instant-eval-judge-hosted-switch.service.ts";

const PROJECT_UNKNOWN_MESSAGE =
  "Instant Evals has not learned this project yet, so it judged nothing.";
const NOT_CONFIGURED_MESSAGE =
  "Instant Evals judges only on LangWatch cloud, so this installation judged nothing.";
const LANGWATCH_JUDGE_NOT_CONFIGURED_MESSAGE =
  "LangWatch Judge (preview) is not set up on this installation yet, so it cannot judge.";
const SWITCHES_UNREADABLE_MESSAGE =
  "LangWatch could not read this organization's hosted model settings, so it judged nothing. Retry soon.";

type InstantEvalJudgeAdmissionDeps = Readonly<{
  repositories: Pick<InstantEvalJudgeRepositories, "projects" | "usageBilling" | "spend" | "holds">;
  classifier: InstantEvalClassifierChannel | undefined;
  hostedSwitch: InstantEvalJudgeHostedSwitchService;
  isCloud: boolean;
  /** Whether the route table can answer LangWatch Judge, asked as a scenario asks it. */
  isScenarioJudgeConfigured: () => boolean;
  logger: Pick<Logger, "warn">;
}>;

export class InstantEvalJudgeAdmissionService {
  private constructor(private readonly deps: InstantEvalJudgeAdmissionDeps) {}

  static create(deps: InstantEvalJudgeAdmissionDeps): InstantEvalJudgeAdmissionService {
    return new InstantEvalJudgeAdmissionService(deps);
  }

  /**
   * A refusal names its code and calls nothing. `needsLlm`: the hosted classifier cannot answer
   * this call, so an organization kept on it is refused. It is never the fallback of LangWatch
   * Judge, whoever asks it, and a route table without that judge refuses the call.
   */
  async admit({
    projectId,
    isRouted,
    needsLlm = false,
    isLangWatchJudge = false,
    checksFreeBudget = true,
  }: {
    projectId: string;
    isRouted: boolean;
    needsLlm?: boolean;
    isLangWatchJudge?: boolean;
    checksFreeBudget?: boolean;
  }): Promise<InstantEvalJudgeAdmission> {
    const placed = await this.placed({
      projectId,
      isRouted,
      needsLlm: needsLlm || isLangWatchJudge,
    });
    if (placed.outcome === "refused") return placed;
    if (isLangWatchJudge && !this.deps.isScenarioJudgeConfigured()) {
      const message = LANGWATCH_JUDGE_NOT_CONFIGURED_MESSAGE;
      return refused({ code: "classifier_not_configured", message });
    }
    if (!checksFreeBudget) return placed;
    const { organizationId } = placed;
    const { budget, spentNanoUsd, posted } = await InstantEvalJudgeCallHoldService.budgetOf({
      repositories: this.deps.repositories,
      organizationId,
    });
    if (budget.outcome === "exhausted") {
      return InstantEvalJudgeCallHoldService.exhausted({ spentNanoUsd });
    }
    return budget.outcome === "uncapped" ? placed : { ...placed, spentNanoUsd, posted };
  }

  /**
   * The admission before any budget, which an unmetered classify checks too. A caller that names
   * its organization has no project to place.
   */
  async placed({
    projectId,
    organizationId: named,
    isRouted,
    needsLlm = false,
  }: {
    projectId: string;
    organizationId?: string | undefined;
    isRouted: boolean;
    needsLlm?: boolean;
  }): Promise<InstantEvalJudgeAdmission> {
    // Off cloud nothing judges, so the project's placement is never the reason to give. A routed
    // call needs no hosted classifier key: boot checks the keys its table can reach.
    if (!this.deps.isCloud || (!this.deps.classifier && !isRouted)) {
      return refused({ code: "classifier_not_configured", message: NOT_CONFIGURED_MESSAGE });
    }
    const placement = named
      ? ({ outcome: "placed", organizationId: named } as const)
      : await this.deps.repositories.projects.getPlacement({ projectId });
    if (placement.outcome === "unknown") {
      // The project catch-up teaches it: the log names the job, so the gap shows on first refusal.
      this.deps.logger.warn(
        { projectId },
        "Instant Evals judge refused a project it has not learned; retry the project:record-created-facts step in Ops",
      );
      return refused({ code: "instant_eval_project_unknown", message: PROJECT_UNKNOWN_MESSAGE });
    }

    const { organizationId } = placement;
    const reach = await this.deps.hostedSwitch.reachOf({ projectId, organizationId });
    if (reach === "every_model") return { outcome: "admitted", organizationId };
    const isAnswerable = reach === "classifier_only" && !needsLlm && this.deps.classifier;
    return isAnswerable
      ? { outcome: "admitted", organizationId, isClassifierOnly: true }
      : switchRefusalOf(reach);
  }
}

function switchRefusalOf(
  reach: Exclude<InstantEvalHostedReach, "every_model">,
): InstantEvalJudgeRefusal {
  switch (reach) {
    case "none":
      return refused({
        code: "instant_eval_hosted_disabled",
        message: INSTANT_EVAL_HOSTED_DISABLED_MESSAGE,
      });
    case "classifier_only":
      return refused({
        code: "instant_eval_hosted_classifier_only",
        message: INSTANT_EVAL_HOSTED_CLASSIFIER_ONLY_MESSAGE,
      });
    case "unreadable":
      return refused({
        code: "instant_eval_hosted_unreadable",
        message: SWITCHES_UNREADABLE_MESSAGE,
      });
  }
}
