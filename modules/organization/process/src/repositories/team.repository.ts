import type {
  OrganizationTeam,
  OrganizationTeamPage,
  Team,
} from "@langwatch/organization-contract";

export abstract class TeamRepository {
  abstract get(input: { teamId: string; organizationId: string }): Promise<OrganizationTeam>;
  abstract getById(teamId: string): Promise<OrganizationTeam>;
  /**
   * The organization that owns one team, or null when none exists. Unlike {@link getById}, does
   * not exclude archived teams — a project's archived team still belongs to its tenant.
   */
  abstract findOrganizationId(input: { teamId: string }): Promise<string | null>;
  abstract findPersonalTeamOwners(input: {
    organizationId: string;
    teamIds: readonly string[];
  }): Promise<{ teamId: string; ownerUserId: string | null }[]>;
  abstract getBySlug(input: { slug: string; organizationId: string }): Promise<OrganizationTeam>;
  abstract listPage(input: {
    organizationId: string;
    page: number;
    limit: number;
    personalTeamsOf?: { userId: string | null };
  }): Promise<OrganizationTeamPage>;
  /**
   * The organization's live teams. `visibleToUserId` keeps only that person's own personal team;
   * `shouldSkipPersonal` drops every personal team, for the screens an administrator manages.
   */
  abstract findActive(input: {
    organizationId: string;
    visibleToUserId?: string;
    shouldSkipPersonal?: boolean;
  }): Promise<OrganizationTeam[]>;
  /** How many live teams the organization has, shared teams apart from personal workspaces. */
  abstract countActive(input: {
    organizationId: string;
  }): Promise<{ shared: number; personal: number }>;
  abstract create(input: {
    teamId: string;
    name: string;
    slug: string;
    organizationId: string;
  }): Promise<OrganizationTeam>;
  abstract update(input: {
    teamId: string;
    organizationId: string;
    name?: string;
  }): Promise<OrganizationTeam>;
  abstract archive(input: { teamId: string; organizationId: string }): Promise<OrganizationTeam>;
  // A property of function type rather than method shorthand: a test holds a
  // mock built to this abstract class and asserts on this member via
  // `expect(...).toHaveBeenCalledWith`, which is unsafe against a
  // method-shorthand member under `unbound-method`.
  abstract getOrganizationMembers: (input: {
    userIds: string[];
    organizationId: string;
    activeOnly?: boolean;
    /** The caller grants these people team or group access: a Billing-only member is refused. */
    grantingAccess?: boolean;
  }) => Promise<string[]>;
  /**
   * Which of the named organizations this person belongs to, in one read — avoiding a
   * per-organization membership query on every row of a switcher listing.
   */
  abstract memberOrganizationIds(input: {
    userId: string;
    organizationIds: string[];
    activeOnly?: boolean;
  }): Promise<string[]>;

  /** Every organization this person belongs to, for a caller that holds no
   *  candidate list of its own. */
  abstract organizationIdsForMember(input: {
    userId: string;
    activeOnly?: boolean;
  }): Promise<string[]>;

  /** Runs `change` while holding the team's membership lock, so a membership
   *  read, its last-admin check and its write cannot interleave with another. */
  abstract fenceMembershipChange(input: {
    teamId: string;
    organizationId: string;
    expectedUpdatedAt: Team["updatedAt"];
    name?: string;
    removeLegacyUserId?: string;
    change: () => Promise<void>;
  }): Promise<OrganizationTeam>;
}
