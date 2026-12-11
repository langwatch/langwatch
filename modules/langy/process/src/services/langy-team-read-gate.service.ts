import { AggregateProjectIsReadOnlyError, type ProjectApi } from "@langwatch/project-contract";

import type { LangyTeamAccessService } from "./langy-team-access.service.ts";

/** What one read learns about the reader and the project's team (ADR-232). */
export const LANGY_TEAM_READ = {
  /** Team Langy is not released here, or the project can have no team: no team row exists. */
  NO_TEAM: "no_team",
  MEMBER: "member",
  NOT_MEMBER: "not_member",
} as const;

export type LangyTeamReadAnswer = (typeof LANGY_TEAM_READ)[keyof typeof LANGY_TEAM_READ];

type LangyTeamReadGateOptions = {
  projects: Pick<ProjectApi, "getOrganizationId">;
  team: Pick<LangyTeamAccessService, "isTeamReleasedFor" | "isTeamMember">;
};

/**
 * The live team question every read and write path asks: the release flag under the project's
 * organisation first, and membership only where team Langy is released (ADR-232 decision 6).
 */
export class LangyTeamReadGateService {
  static create(options: LangyTeamReadGateOptions): LangyTeamReadGateService {
    return new LangyTeamReadGateService(options);
  }

  private constructor(private readonly deps: LangyTeamReadGateOptions) {}

  async ask({
    projectId,
    userId,
  }: {
    projectId: string;
    userId: string;
  }): Promise<LangyTeamReadAnswer> {
    const organizationId = await this.deps.projects.getOrganizationId(projectId);
    const released = await this.deps.team.isTeamReleasedFor({ userId, projectId, organizationId });
    if (!released) return LANGY_TEAM_READ.NO_TEAM;

    try {
      const isMember = await this.deps.team.isTeamMember({
        userId,
        projectId,
        releaseAsked: true,
      });
      return isMember ? LANGY_TEAM_READ.MEMBER : LANGY_TEAM_READ.NOT_MEMBER;
    } catch (error) {
      if (AggregateProjectIsReadOnlyError.is(error)) return LANGY_TEAM_READ.NO_TEAM;
      throw error;
    }
  }
}
