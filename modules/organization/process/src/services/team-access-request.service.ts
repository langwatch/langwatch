import {
  SeatRequestNoEmailError,
  type TeamAccessRequestOutcome,
} from "@langwatch/organization-contract";

import type { OrganizationMembershipRepository } from "../repositories/organization-membership.repository.ts";
import type { OrganizationAccessNoticeService } from "./organization-access-notice.service.ts";

/** The reads that decide whose administrators a project link's ask goes to. */
export interface TeamAccessRequestPeers {
  /** The organization of each live project with this address; project slugs are unique. */
  projectOrganizationIds(input: { slug: string }): Promise<string[]>;
  /** Whether the person may ask for team access there: what the route asks of its own scope. */
  mayRequestTeamAccess(input: { organizationId: string; userId: string }): Promise<boolean>;
}

type Dependencies = Readonly<{
  members: Pick<OrganizationMembershipRepository, "getMembership" | "findMembershipStates">;
  notices: Pick<OrganizationAccessNoticeService, "recordTeamAccessRequest">;
  peers: TeamAccessRequestPeers;
}>;

/** Where an ask goes: the organization's administrators, and the project it names, if any. */
type TeamAccessTarget = Readonly<{ organizationId: string; projectSlug: string | null }>;

/**
 * A member asks to be added to a team (team-access-waiting.feature). A project link's ask goes to
 * the organization holding the project when the member belongs to it; any other slug is not
 * named, and a repeat is answered on the slug as asked, so the answer never tells if it exists.
 */
export class TeamAccessRequestService {
  static create(dependencies: Dependencies): TeamAccessRequestService {
    return new TeamAccessRequestService(dependencies);
  }

  private constructor(private readonly dependencies: Dependencies) {}

  async request({
    organizationId,
    userId,
    projectSlug,
  }: {
    organizationId: string;
    userId: string;
    projectSlug: string | null;
  }): Promise<TeamAccessRequestOutcome> {
    const target = await this.targetOf({ organizationId, userId, projectSlug });
    const membership = await this.dependencies.members.getMembership({
      organizationId: target.organizationId,
      userId,
    });
    const email = membership.user.email?.toLowerCase();
    if (!email) throw new SeatRequestNoEmailError();
    return this.dependencies.notices.recordTeamAccessRequest({
      organizationId: target.organizationId,
      email,
      name: membership.user.name,
      projectSlug: target.projectSlug,
      requestedSlug: projectSlug,
    });
  }

  private async targetOf({
    organizationId,
    userId,
    projectSlug,
  }: {
    organizationId: string;
    userId: string;
    projectSlug: string | null;
  }): Promise<TeamAccessTarget> {
    if (!projectSlug) return { organizationId, projectSlug: null };
    const [owner] = await this.dependencies.peers.projectOrganizationIds({ slug: projectSlug });
    if (owner === organizationId) return { organizationId, projectSlug };
    if (owner && (await this.belongsTo({ organizationId: owner, userId }))) {
      return { organizationId: owner, projectSlug };
    }
    return { organizationId, projectSlug: null };
  }

  /** An enabled member there who may ask, as the route asks of the organization it was sent to. */
  private async belongsTo({
    organizationId,
    userId,
  }: {
    organizationId: string;
    userId: string;
  }): Promise<boolean> {
    const states = await this.dependencies.members.findMembershipStates({ userId });
    const enabled = states.some(
      (state) => state.organizationId === organizationId && !state.disabled,
    );
    return enabled && this.dependencies.peers.mayRequestTeamAccess({ organizationId, userId });
  }
}
