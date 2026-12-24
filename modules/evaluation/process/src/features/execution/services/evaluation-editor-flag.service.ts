import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

const logger = createLogger("langwatch:evaluation:editor-flag");

export const ONLINE_EVALUATIONS_EDITOR_FLAG = "release_online_evaluations_editor" as const;

type EvaluationEditorFlagDeps = Readonly<{
  flags: Pick<FeatureFlagApi, "isEnabled">;
  projects: Pick<ProjectApi, "findOrganizationId">;
}>;

/** Whether a project runs its online evaluations on the editor's runtime (ADR-239, ADR-275). */
export class EvaluationEditorFlagService {
  static create(deps: EvaluationEditorFlagDeps): EvaluationEditorFlagService {
    return new EvaluationEditorFlagService(deps);
  }

  private constructor(private readonly deps: EvaluationEditorFlagDeps) {}

  /** On, off, or the lookup's own error: for reads that refuse while off, not runs. */
  async isOnStrictly(
    projectId: string,
    organizationOf?: () => Promise<string | undefined>,
  ): Promise<boolean> {
    const organizationId = organizationOf
      ? await organizationOf()
      : await this.deps.projects.findOrganizationId(projectId);
    if (!organizationId) return false;
    return this.deps.flags.isEnabled(ONLINE_EVALUATIONS_EDITOR_FLAG, {
      kind: "project",
      projectId,
      organizationId,
    });
  }

  /** An unreadable flag reads as off, which leaves every run as it was before the editor. */
  async isOn(
    projectId: string,
    organizationOf?: () => Promise<string | undefined>,
  ): Promise<boolean> {
    try {
      const organizationId = organizationOf
        ? await organizationOf()
        : await this.deps.projects.findOrganizationId(projectId);
      if (!organizationId) return false;
      return await this.deps.flags.isEnabled(ONLINE_EVALUATIONS_EDITOR_FLAG, {
        kind: "project",
        projectId,
        organizationId,
      });
    } catch (error) {
      logger.warn(
        { projectId, error: error instanceof Error ? error.message : String(error) },
        "Could not read whether the project runs online evaluations on the editor's runtime; reading off",
      );
      return false;
    }
  }
}
