/**
 * What an organization's flags say about LangWatch's hosted judge: routed (ADR-190 decision 8) or
 * switched off; one kept on the hosted classifier is never routed. Each is read for the project
 * within its organization, shared with the kept-results flag (ADR-189 section 5).
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */
import type { FeatureFlagApi, FeatureFlagKey } from "@langwatch/feature-flag-contract";
import {
  INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG,
  INSTANT_EVALS_HOSTED_DISABLED_FLAG,
  INSTANT_EVALS_ROUTED_EVERY_CALL_FLAG,
  INSTANT_EVALS_ROUTED_FLAG,
} from "@langwatch/instant-eval-judge-contract";

import type { EvaluationJudgeRouting } from "./evaluation-judge-route.service.ts";

type OrganizationFlagRead = Readonly<{
  flagKey: FeatureFlagKey;
  projectId: string;
  organizationId: string | undefined;
}>;

export class EvaluationJudgeRoutingService implements EvaluationJudgeRouting {
  static create(deps: { flags: Pick<FeatureFlagApi, "isEnabled"> }): EvaluationJudgeRoutingService {
    return new EvaluationJudgeRoutingService(deps.flags);
  }

  private constructor(private readonly flags: Pick<FeatureFlagApi, "isEnabled">) {}

  readonly isRouted = (input: {
    projectId: string;
    organizationId: string | undefined;
  }): Promise<boolean> =>
    this.isRouteFlagged({ flagKey: "release_instant_evals_judge_router", ...input });

  readonly isInstantRouted = ({
    projectId,
    organizationId,
    isEveryCall,
  }: {
    projectId: string;
    organizationId: string | undefined;
    isEveryCall?: true;
  }): Promise<boolean> =>
    this.isRouteFlagged({
      flagKey: isEveryCall ? INSTANT_EVALS_ROUTED_EVERY_CALL_FLAG : INSTANT_EVALS_ROUTED_FLAG,
      projectId,
      organizationId,
    });

  readonly isHostedOff = (input: {
    projectId: string;
    organizationId: string | undefined;
  }): Promise<boolean> =>
    this.isOrganizationFlagged({ flagKey: INSTANT_EVALS_HOSTED_DISABLED_FLAG, ...input });

  readonly isLangWatchJudgeOn = (input: {
    projectId: string;
    organizationId: string | undefined;
  }): Promise<boolean> =>
    this.isOrganizationFlagged({ flagKey: "release_langwatch_judge_preview", ...input });

  /** Whether the organization is kept on the hosted classifier, so no LLM judges for it. */
  readonly isClassifierOnly = (input: {
    projectId: string;
    organizationId: string | undefined;
  }): Promise<boolean> =>
    this.isOrganizationFlagged({ flagKey: INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG, ...input });

  /** A routing flag, which an organization kept on the hosted classifier never follows. */
  private async isRouteFlagged(input: OrganizationFlagRead): Promise<boolean> {
    if (!(await this.isOrganizationFlagged(input))) return false;
    const { projectId, organizationId } = input;
    return !(await this.isClassifierOnly({ projectId, organizationId }));
  }

  /** A project with no organization reads as off: no organization rule could name it. */
  private async isOrganizationFlagged({
    flagKey,
    projectId,
    organizationId,
  }: OrganizationFlagRead): Promise<boolean> {
    if (!organizationId) return false;
    return this.flags.isEnabled(flagKey, { kind: "project", projectId, organizationId });
  }
}
