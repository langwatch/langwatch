import { LANGY_TEAM_ACTOR_USER_ID } from "@langwatch/langy-contract";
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

/** One read's or one turn's team answer, asked at most once and only when a check needs it. */
export type AskTeam = () => Promise<LangyTeamReadAnswer>;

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

  /** The one place a missing gate is read: team Langy is not wired here, so there is no team. */
  static answerOf({
    gate,
    projectId,
    userId,
  }: {
    gate: Pick<LangyTeamReadGateService, "ask"> | null | undefined;
    projectId: string;
    userId: string;
  }): Promise<LangyTeamReadAnswer> {
    return gate ? gate.ask({ projectId, userId }) : Promise.resolve(LANGY_TEAM_READ.NO_TEAM);
  }

  /** One read's or one turn's team answer: asked on first need, then reused, a failure too. */
  static askOnce(input: Parameters<typeof LangyTeamReadGateService.answerOf>[0]): AskTeam {
    let asked: Promise<LangyTeamReadAnswer> | null = null;
    return () => (asked ??= LangyTeamReadGateService.answerOf(input));
  }

  private constructor(private readonly deps: LangyTeamReadGateOptions) {}

  /**
   * A team turn no person started (ADR-232 decision 15) asks only the release: the team is its own
   * member wherever team Langy is on. A project that holds no team conversation still starts
   * private.
   */
  async askForTeam({ projectId }: { projectId: string }): Promise<LangyTeamReadAnswer> {
    const organizationId = await this.deps.projects.getOrganizationId(projectId);
    const released = await this.deps.team.isTeamReleasedFor({
      userId: LANGY_TEAM_ACTOR_USER_ID,
      projectId,
      organizationId,
    });
    return released ? LANGY_TEAM_READ.MEMBER : LANGY_TEAM_READ.NO_TEAM;
  }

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
      const isMember = await this.deps.team.isTeamMember({ userId, projectId });
      return isMember ? LANGY_TEAM_READ.MEMBER : LANGY_TEAM_READ.NOT_MEMBER;
    } catch (error) {
      if (AggregateProjectIsReadOnlyError.is(error)) return LANGY_TEAM_READ.NO_TEAM;
      throw error;
    }
  }
}
