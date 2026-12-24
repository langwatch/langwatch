/**
 * ADR-092 — the read port. This package holds authorization POLICIES;
 * adapters implement the queries. Methods return stored facts, no policy,
 * and follow the repository naming convention (findX, never getX).
 */
import type { GrantCondition, ShareableResourceKind } from "@langwatch/authorization";
import type { ApiKeyOrigin, AuthzPrincipalRef, CollectedBinding } from "@langwatch/authz-contract";
import type { Instant } from "@langwatch/time";

/** OrganizationUser.role, or null when no membership row exists. */
export type OrganizationRole = "ADMIN" | "MEMBER" | "EXTERNAL" | "DEVELOPER";

/**
 * OrganizationUser row: role + disabled flag. Both are facts; collector
 * decides if disabled membership counts.
 */
export type OrganizationMembership = {
  role: OrganizationRole;
  disabled: boolean;
};

/** A CustomRole row's permission payload, unparsed - the collector applies
 *  the documented lenient parse (malformed JSON degrades to no grants). */
export type CustomRolePermissionsRow = {
  id: string;
  permissions: unknown;
};

/** ADR-057 ShareLink row, exactly the fields the shim reads. Liveness
 *  (expiry, view budget) is POLICY and stays in the collector. `resourceType`
 *  restates the Prisma enum rather than reusing ShareableResourceKind, since
 *  it mirrors the stored column and the collector maps one onto the other. */
export type ShareLinkRow = {
  resourceType: "TRACE" | "THREAD";
  resourceId: string;
  projectId: string;
  visibility: "PUBLIC" | "ORGANIZATION" | "PROJECT";
  expiresAt: Instant | null;
  maxViews: number | null;
  viewCount: number;
  /** Who made the link; absent where the record names nobody. */
  createdByUserId?: string;
};

type FindFirstDelegate = {
  findFirst(args: unknown): Promise<unknown>;
};
type FindUniqueDelegate = {
  findUnique(args: unknown): Promise<unknown>;
};
type FindManyDelegate = {
  findMany(args: unknown): Promise<unknown[]>;
};

/**
 * The structural database capability used by private AuthZ repositories.
 * A runtime may provide Prisma (normally through a one-time structural cast),
 * but generated client types and values never cross this package boundary.
 */
export type AuthzDatabase = Readonly<{
  organizationUser: FindFirstDelegate & FindManyDelegate;
  roleBinding: FindManyDelegate;
  teamUser: FindManyDelegate;
  customRole: FindManyDelegate;
  apiKey: FindUniqueDelegate & FindManyDelegate;
  shareLink: FindManyDelegate;
  project: FindUniqueDelegate & FindManyDelegate;
  team: FindUniqueDelegate & FindManyDelegate;
  groupMembership: FindManyDelegate;
  grant: FindManyDelegate & FindFirstDelegate;
  role: FindManyDelegate & FindFirstDelegate;
  grantUsage: FindManyDelegate;
  user: FindManyDelegate;
  group: FindManyDelegate;
  auditLog: FindFirstDelegate;
}>;

/** One shared read as the minter needs it: the grant, the member project and its window, and
 *  the braid a change replaced, absent on every other grant (ADR-201 §2). An `unreadable`
 *  condition reads nothing but still shuts out the grant it replaces. */
export type SharedReadRow = {
  grantId: string;
  memberProjectId: string;
  condition: GrantCondition | "unreadable";
  expiresAt: Instant | null;
  replacesGrantId?: string;
  /** Who attached the grant; absent where the record names nobody. */
  createdByUserId?: string;
};

/** A project that is personal, or sits in a personal team, and whose it is. */
export type PersonalProjectRow = {
  projectId: string;
  teamId: string;
  organizationId: string;
  ownerUserId: string | null;
};

/** Whether a project is personal, or sits in a personal team, and whose it is. */
export type ProjectOwnershipRow = {
  projectId: string;
  teamId: string;
  isPersonal: boolean;
  ownerUserId: string | null;
};

/** A personal team and whose it is. */
export type PersonalTeamRow = { teamId: string; ownerUserId: string | null };

/** Whether a scope is personal, and whose; null where the records name no owner, or two. */
type PersonalFacts = { isPersonal?: boolean; ownerUserId?: string | null };

/** Where a live project sits, its kind, and whether it is personal and whose. */
export type ProjectLineage = {
  teamId: string;
  organizationId: string;
  kind?: string;
} & PersonalFacts;

/**
 * The lineage reads both ports need: resolving a scope reference (read
 * side) and validating a write target's tenancy (write side) ask the same
 * two questions. Declared once here so the two ports cannot drift apart.
 */

export abstract class ScopeLineageRepository {
  // Properties of function type rather than method shorthand: tests hold a
  // mock built to this class and assert on these members via
  // `expect(...).toHaveBeenCalledWith`, which is unsafe against a
  // method-shorthand member under `unbound-method`.
  /** Null when the project is unknown or archived; personal when it or its team is. */
  abstract findProjectLineage: (args: { projectId: string }) => Promise<ProjectLineage | null>;
  /** A team's organization, personal flag, owner and name, or null when the team is unknown. */
  abstract findTeamOrganization: (args: {
    teamId: string;
  }) => Promise<({ organizationId: string; name?: string } & PersonalFacts) | null>;
}

export abstract class AuthzReadRepository extends ScopeLineageRepository {
  // Function-typed properties below, not method shorthand: test mocks are
  // asserted on directly, which trips `unbound-method` on shorthand members.

  /** Many projects' lineage in one read, by project id; unknown and archived ones are absent. */
  abstract findProjectLineages: (args: {
    projectIds: readonly string[];
  }) => Promise<Map<string, { teamId: string; organizationId: string; kind: string }>>;

  /** The personal ones among these projects, archived ones included, in one read. */
  abstract findPersonalProjects: (args: {
    projectIds: readonly string[];
  }) => Promise<PersonalProjectRow[]>;
  /** Whether each of these is personal, archived ones included, in one read; unknown are absent. */
  abstract findProjectOwnerships: (args: {
    projectIds: readonly string[];
  }) => Promise<ProjectOwnershipRow[]>;
  /** The personal ones among these teams, in one read. */
  abstract findPersonalTeams: (args: { teamIds: readonly string[] }) => Promise<PersonalTeamRow[]>;

  /** The live `project-reader` grants a reader project holds (ADR-177); a window that does
   *  not parse is left out, and so is a braid any row, live or revoked, replaced (ADR-201 §2). */
  abstract findLiveSharedReads: (args: {
    organizationId: string;
    readerProjectId: string;
  }) => Promise<SharedReadRow[]>;

  /**
   * The membership row, disabled or not, or null when there is none. The
   * previous `findOrganizationRole` reported only the role, so a disabled
   * member looked like an absent one and kept every permission.
   */
  abstract findOrganizationMembership: (args: {
    userId: string;
    organizationId: string;
  }) => Promise<OrganizationMembership | null>;
  /** User ids of the ADMIN memberships whose seat is not disabled; none for an unknown org. */
  abstract findActiveAdministratorIds: (args: { organizationId: string }) => Promise<string[]>;
  /** User ids of every membership whose seat is not disabled, by id, at most `limit`. */
  abstract findActiveMemberIds: (args: {
    organizationId: string;
    limit: number;
  }) => Promise<string[]>;
  /** Direct user bindings - viaGroupId null. Fenced on an ACTIVE membership. */
  abstract findUserBindings: (args: {
    userId: string;
    organizationId: string;
  }) => Promise<CollectedBinding[]>;
  /** Bindings reaching the user through a group - viaGroupId set. */
  abstract findGroupBindings: (args: {
    userId: string;
    organizationId: string;
  }) => Promise<CollectedBinding[]>;
  abstract findApiKeyBindings: (args: {
    apiKeyId: string;
    organizationId: string;
  }) => Promise<CollectedBinding[]>;
  /**
   * An API key's owner, for the ADR-092 §9 ceiling; its maker and source keys only when it was
   * made through another key. A null `userId` is a SERVICE key: no owner, so no ceiling.
   * `null` means the key itself is unknown.
   */
  abstract findApiKeyOwner: (apiKeyId: string) => Promise<ApiKeyOrigin | null>;
  /** What a key is called, for the audit rows that name it; null when the key is unknown. */
  abstract findApiKeyName: (apiKeyId: string) => Promise<string | null>;
  /** When the newest of these audit rows was written; null when there is none of them. */
  abstract findNewestAuditRowAt: (input: {
    organizationId: string;
    ids: readonly string[];
  }) => Promise<Instant | null>;
  /**
   * The permission payloads for custom roles the principal's bindings
   * reference, fenced by organization + principal - a role id alone is
   * not a tenancy proof.
   */
  abstract findCustomRolePermissions: (args: {
    organizationId: string;
    principal: AuthzPrincipalRef;
    customRoleIds: readonly string[];
  }) => Promise<CustomRolePermissionsRow[]>;
  /**
   * ShareLink rows for presented tokens; MUST filter by token possession in
   * query. organizationId optional to skip lineage re-resolve.
   */
  abstract findShareLinks: (args: {
    projectId: string;
    tokens: readonly string[];
    links: readonly { kind: ShareableResourceKind; id: string }[];
    organizationId?: string;
  }) => Promise<ShareLinkRow[]>;

  /**
   * OPTIONAL: route between two heads by returning single-head view. Prevents
   * cutover TTL expiring mid-collect (bindings + grants mismatch).
   */
  abstract beginPass?(): AuthzReadRepository;
}
