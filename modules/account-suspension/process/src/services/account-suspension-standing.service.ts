/** Where a person stands in each organization they belong to: their own, or shared (ADR-209). */
import type { SharedOrganization } from "@langwatch/account-suspension-contract";
import { MemberNotFoundError, type OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";

/** How many other members a shared organization names in the answer. */
const OTHER_MEMBERS_SHOWN = 5;
/** Enough for any real organization; a larger one is reported shared, never sole. */
const MEMBERS_READ = 500;

export type Standing = Readonly<{
  own: readonly { organizationId: string; organizationName: string; projectIds: string[] }[];
  shared: readonly SharedOrganization[];
  enabledMemberships: readonly string[];
}>;

type Peers = Readonly<{
  organizations: Pick<
    OrganizationApi,
    "organizationIdsForMember" | "listMembers" | "getMember" | "findProvisioningSummary"
  >;
  projects: Pick<ProjectApi, "listIdsByOrganization">;
}>;

export class AccountSuspensionStandingService {
  private constructor(private readonly peers: Peers) {}

  static create(peers: Peers): AccountSuspensionStandingService {
    return new AccountSuspensionStandingService(peers);
  }

  /** An organization is the person's own when no other enabled membership is in it. */
  async of({ userId }: { userId: string }): Promise<Standing> {
    const organizationIds = await this.peers.organizations.organizationIdsForMember({
      userId,
      activeOnly: false,
    });
    const own: Standing["own"][number][] = [];
    const shared: SharedOrganization[] = [];
    const enabledMemberships: string[] = [];
    for (const organizationId of [...new Set(organizationIds)].toSorted()) {
      const [{ members, totalCount }, enabled, summary, projectIds] = await Promise.all([
        this.peers.organizations.listMembers({
          organizationId,
          includeDisabled: true,
          limit: MEMBERS_READ,
        }),
        this.isEnabledMember({ organizationId, userId }),
        this.peers.organizations.findProvisioningSummary(organizationId),
        this.peers.projects.listIdsByOrganization({ organizationId }),
      ]);
      const organizationName = summary?.name ?? organizationId;
      if (enabled) enabledMemberships.push(organizationId);
      const others = members.filter(
        (member) => member.userId !== userId && member.disabledAt === null,
      );
      if (others.length === 0 && totalCount <= members.length) {
        own.push({ organizationId, organizationName, projectIds });
        continue;
      }
      shared.push({
        organizationId,
        organizationName,
        otherActiveMembers: others.length,
        otherMembers: others
          .slice(0, OTHER_MEMBERS_SHOWN)
          .map((member) => ({ userId: member.userId, email: member.user.email })),
        projects: projectIds.length,
      });
    }
    return { own, shared, enabledMemberships };
  }

  /** Read by itself, never from a page of members, so a large organization cannot hide it. */
  private async isEnabledMember({
    organizationId,
    userId,
  }: {
    organizationId: string;
    userId: string;
  }): Promise<boolean> {
    try {
      const member = await this.peers.organizations.getMember({ organizationId, userId });
      return member.disabledAt === null;
    } catch (error) {
      if (error instanceof MemberNotFoundError) return false;
      throw error;
    }
  }
}
