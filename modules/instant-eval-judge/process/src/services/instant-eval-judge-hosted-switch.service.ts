/**
 * What LangWatch's operators decided an organization may reach here: every hosted model, the
 * hosted classifier alone, or none. A switch that cannot be read is never taken as off.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-hosted-switches.feature
 */
import type { FeatureFlagApi, FeatureFlagKey } from "@langwatch/feature-flag-contract";
import {
  INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG,
  INSTANT_EVALS_HOSTED_DISABLED_FLAG,
} from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";

export type InstantEvalHostedReach = "every_model" | "classifier_only" | "none" | "unreadable";

type HostedSwitchDeps = Readonly<{
  flags: Pick<FeatureFlagApi, "resolveEnabledState">;
  logger: Pick<Logger, "warn">;
}>;

type HostedSwitchTarget = Readonly<{ projectId: string; organizationId: string }>;

export class InstantEvalJudgeHostedSwitchService {
  private constructor(private readonly deps: HostedSwitchDeps) {}

  static create(deps: HostedSwitchDeps): InstantEvalJudgeHostedSwitchService {
    return new InstantEvalJudgeHostedSwitchService(deps);
  }

  /** Off wins over classifier only; either one unreadable means neither can be ruled out. */
  async reachOf(target: HostedSwitchTarget): Promise<InstantEvalHostedReach> {
    const [disabled, classifierOnly] = await Promise.all([
      this.stateOf({ flag: INSTANT_EVALS_HOSTED_DISABLED_FLAG, target }),
      this.stateOf({ flag: INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG, target }),
    ]);
    if (disabled === "on") return "none";
    if (disabled === "unreadable" || classifierOnly === "unreadable") return "unreadable";
    return classifierOnly === "on" ? "classifier_only" : "every_model";
  }

  private async stateOf({ flag, target }: { flag: FeatureFlagKey; target: HostedSwitchTarget }) {
    try {
      const state = await this.deps.flags.resolveEnabledState(flag, { kind: "project", ...target });
      if (state === "unreadable") this.warn({ flag, target });
      return state;
    } catch (error) {
      this.warn({ flag, target, error });
      return "unreadable" as const;
    }
  }

  private warn({
    flag,
    target,
    error,
  }: {
    flag: FeatureFlagKey;
    target: HostedSwitchTarget;
    error?: unknown;
  }): void {
    this.deps.logger.warn(
      { ...target, flag, error },
      "Instant Evals judge could not read an organization's hosted model switch; it judged nothing",
    );
  }
}
