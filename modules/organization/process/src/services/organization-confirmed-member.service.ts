import type { OrganizationMembershipRepository } from "../repositories/organization-membership.repository.ts";

type OrganizationConfirmedMemberDependencies = {
  repository: Pick<OrganizationMembershipRepository, "findActiveMemberUsers">;
};

/** ADR-210: an active, enabled member with a confirmed address vouches for the ownerless keys. */
export class OrganizationConfirmedMemberService {
  static create(
    dependencies: OrganizationConfirmedMemberDependencies,
  ): OrganizationConfirmedMemberService {
    return new OrganizationConfirmedMemberService(dependencies);
  }

  private constructor(private readonly dependencies: OrganizationConfirmedMemberDependencies) {}

  async holdsConfirmedMember({ organizationId }: { organizationId: string }): Promise<boolean> {
    const members = await this.dependencies.repository.findActiveMemberUsers(organizationId);

    return members.some((member) => member.emailVerified);
  }
}
