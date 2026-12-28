/**
 * Whether a project's schedules may run, asked by each scheduled process as it fires.
 * Spec: modules/project/specs/scheduled-work.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";

import type { ProjectRepository } from "../repositories/project.repository.ts";

type Dependencies = Readonly<{
  projects: Pick<ProjectRepository, "findOrganizationId">;
  authorization: Pick<AuthzApi, "getStanding">;
}>;

/**
 * A suspension stops a project's schedules by the standing it changes, not by touching them
 * (ADR-209): nothing is recorded here, so a lift lets the same schedules run again. A read that
 * fails throws, so the caller retries instead of running.
 */
export class ProjectScheduledWorkService {
  private constructor(private readonly deps: Dependencies) {}

  static create(deps: Dependencies): ProjectScheduledWorkService {
    return new ProjectScheduledWorkService(deps);
  }

  async mayRun({ projectId }: { projectId: string }): Promise<boolean> {
    const organizationId = await this.deps.projects.findOrganizationId(projectId);
    if (!organizationId) return false;
    const standing = await this.deps.authorization.getStanding({ organizationId, userId: null });
    return standing.organization;
  }
}
