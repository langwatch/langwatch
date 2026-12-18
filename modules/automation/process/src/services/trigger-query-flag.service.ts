import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

const logger = createLogger("langwatch:automation:trigger-query-flag");

export const ONLINE_EVALUATIONS_EDITOR_FLAG = "release_online_evaluations_editor" as const;

type TriggerQueryFlagDeps = Readonly<{
  flags: Pick<FeatureFlagApi, "isEnabled">;
  projects: Pick<ProjectApi, "findOrganizationId">;
}>;

/** Whether a project's triggers may hold a query and match by its plan. */
export class TriggerQueryFlagService {
  static create(deps: TriggerQueryFlagDeps): TriggerQueryFlagService {
    return new TriggerQueryFlagService(deps);
  }

  private constructor(private readonly deps: TriggerQueryFlagDeps) {}

  /** An unreadable flag reads as off, which leaves every trigger on its old path. */
  async isOn(projectId: string): Promise<boolean> {
    try {
      const organizationId = await this.deps.projects.findOrganizationId(projectId);
      if (!organizationId) return false;
      return await this.deps.flags.isEnabled(ONLINE_EVALUATIONS_EDITOR_FLAG, {
        kind: "project",
        projectId,
        organizationId,
      });
    } catch (error) {
      logger.warn(
        { projectId, error: error instanceof Error ? error.message : String(error) },
        "Could not read whether the project's triggers match by query; reading off",
      );
      return false;
    }
  }
}

/** The flag as the save and the runtime read it. */
export type TriggerQueryFlag = Pick<TriggerQueryFlagService, "isOn">;
