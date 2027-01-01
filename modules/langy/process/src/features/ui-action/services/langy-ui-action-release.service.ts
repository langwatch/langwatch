import type { FeatureFlagApi, FrontendFeatureFlag } from "@langwatch/feature-flag-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

const logger = createLogger("langwatch:langy:ui-action-release");

/** Which page families' rollouts are off for a caller. A flag that cannot be read is off. */
export class LangyUiActionReleaseService {
  static create(deps: {
    featureFlags: Pick<FeatureFlagApi, "isEnabled">;
    projects: Pick<ProjectApi, "findIdentity">;
  }): LangyUiActionReleaseService {
    return new LangyUiActionReleaseService(deps);
  }

  private constructor(
    private readonly deps: {
      featureFlags: Pick<FeatureFlagApi, "isEnabled">;
      projects: Pick<ProjectApi, "findIdentity">;
    },
  ) {}

  async findClosed({
    flags,
    projectId,
    userId,
  }: {
    flags: readonly FrontendFeatureFlag[];
    projectId: string;
    userId: string;
  }): Promise<FrontendFeatureFlag[]> {
    if (flags.length === 0) return [];
    try {
      const project = await this.deps.projects.findIdentity(projectId);
      if (!project) return [...flags];
      const { organizationId } = project;
      const reads = await Promise.all(
        flags.map(async (flag) => ({
          flag,
          isOn: await this.deps.featureFlags.isEnabled(flag, {
            kind: "project",
            userId,
            projectId,
            organizationId,
          }),
        })),
      );
      return reads.filter(({ isOn }) => !isOn).map(({ flag }) => flag);
    } catch (error) {
      logger.warn({ error, projectId }, "page action flags could not be read, holding them closed");
      return [...flags];
    }
  }
}
