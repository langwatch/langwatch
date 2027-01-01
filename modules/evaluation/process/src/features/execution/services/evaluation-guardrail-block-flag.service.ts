import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

const logger = createLogger("langwatch:evaluation:guardrail-block-flag");

export const GUARDRAILS_BLOCK_UNJUDGED_FLAG = "release_guardrails_block_unjudged" as const;

type EvaluationGuardrailBlockFlagDeps = Readonly<{
  flags: Pick<FeatureFlagApi, "isEnabled">;
  projects: Pick<ProjectApi, "findOrganizationId">;
}>;

/** Whether a project's REST and SDK guardrails pass only what their evaluator judged (ADR-282). */
export class EvaluationGuardrailBlockFlagService {
  static create(deps: EvaluationGuardrailBlockFlagDeps): EvaluationGuardrailBlockFlagService {
    return new EvaluationGuardrailBlockFlagService(deps);
  }

  private constructor(private readonly deps: EvaluationGuardrailBlockFlagDeps) {}

  /** An unreadable flag reads as off, its default. */
  async isOn(projectId: string): Promise<boolean> {
    try {
      const organizationId = await this.deps.projects.findOrganizationId(projectId);
      if (!organizationId) return false;
      return await this.deps.flags.isEnabled(GUARDRAILS_BLOCK_UNJUDGED_FLAG, {
        kind: "project",
        projectId,
        organizationId,
      });
    } catch (error) {
      logger.warn(
        { projectId, error },
        "Could not read whether the project's guardrails block what was not judged; reading off",
      );
      return false;
    }
  }
}
