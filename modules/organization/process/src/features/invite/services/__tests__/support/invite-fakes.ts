import type { LedgerActor } from "@langwatch/authorization";
/**
 * In-memory fakes for the ports the invite services are composed from. Each
 * stores real state (a Map, a Set) rather than counting calls, so a test
 * asserts the world the services actually left behind.
 */
import type {
  AuthzApi,
  AuthzGrantsService,
  AuthzAttachBindingsInput,
  AuthzAttachBindingsOutput,
  AuthzRevokeBindingsWhereInput,
  AuthzRevokeBindingsWhereOutput,
  AuthzSetBillingRoleInput,
  GrantScopeTier,
} from "@langwatch/authz-contract";
import type { PlanProvider, Plan } from "@langwatch/entitlement-contract";
import {
  InviteNotFoundError,
  OrganizationNotFoundError,
  type Organization,
  type OrganizationInvite,
  type OrganizationUser,
  type OrganizationUserRole,
} from "@langwatch/organization-contract";
import type { RoleApi } from "@langwatch/role-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant, type Instant } from "@langwatch/time";

import type { OrganizationInviteMail } from "../../../../../channels/organization-invite-mail.channel.ts";
import type { OrganizationInviteRateLimitRepository } from "../../../../../repositories/organization-invite-rate-limit.repository.ts";
import type {
  InviteWithOrganization,
  InviteWithOrganizationAndRequester,
  InviteWithRequester,
  OrganizationInviteRepository,
  WriteInviteInput,
} from "../../../../../repositories/organization-invite.repository.ts";
import type {
  OrganizationInviteSeatCensus,
  InviteServiceDependencies,
} from "../../../../../rules/invite-contracts.rules.ts";
import { InviteSendThrottleService } from "../../invite-send-throttle.service.ts";

const unsupported = <Method>(name: string): Method =>
  (() => {
    throw new Error(`fake does not implement ${name}`);
  }) as Method;

/** One binding this fake's ledger currently holds, keyed by scope + principal + role. */
export type FakeBinding = {
  bindingId: string;
  userId: string;
  role: string;
  customRoleId: string | null;
  scopeType: GrantScopeTier;
  scopeId: string;
  actor: LedgerActor;
};

/**
 * A real (if simplified) grants ledger: `attachBindings` adds, `revokeBindingsWhere` removes,
 * and the dedup key is content — (scope, user, role, customRoleId) — so attaching the exact
 * same binding twice is a no-op duplicate rather than a second row.
 */
export class FakeAuthzGrantsService implements AuthzGrantsService {
  private readonly bindings = new Map<string, FakeBinding>();

  private key(
    binding: Pick<FakeBinding, "scopeType" | "scopeId" | "userId" | "role" | "customRoleId">,
  ): string {
    return `${binding.scopeType}:${binding.scopeId}:${binding.userId}:${binding.role}:${binding.customRoleId ?? ""}`;
  }

  /** Who holds the Billing role, per organization, keyed by the last command that set it. */
  private readonly billingHolders = new Map<string, AuthzSetBillingRoleInput>();

  /** The Billing role write a user holds in an organization, if any. */
  billingRoleOf({
    organizationId,
    userId,
  }: {
    organizationId: string;
    userId: string;
  }): AuthzSetBillingRoleInput | undefined {
    return this.billingHolders.get(`${organizationId}:${userId}`);
  }

  async setBillingRole(input: AuthzSetBillingRoleInput): Promise<void> {
    const key = `${input.organizationId}:${input.userId}`;
    if (input.holds) this.billingHolders.set(key, input);
    else this.billingHolders.delete(key);
  }

  /** The Billing grant goes without the Billing switch, the state ADR-205's repair covers. */
  dropBillingGrant({ organizationId, userId }: { organizationId: string; userId: string }): void {
    this.billingHolders.delete(`${organizationId}:${userId}`);
  }

  /** Every binding currently held for one user, for assertions. */
  bindingsFor(userId: string): FakeBinding[] {
    return Array.from(this.bindings.values()).filter((binding) => binding.userId === userId);
  }

  async attachBindings(args: AuthzAttachBindingsInput): Promise<AuthzAttachBindingsOutput> {
    const attached: string[] = [];
    const duplicates: string[] = [];
    for (const binding of args.bindings) {
      const userId = "userId" in binding.principal ? binding.principal.userId : "";
      const key = this.key({
        scopeType: binding.scopeType,
        scopeId: binding.scopeId,
        userId,
        role: binding.role,
        customRoleId: binding.customRoleId ?? null,
      });
      if (this.bindings.has(key)) {
        duplicates.push(binding.bindingId);
        continue;
      }
      this.bindings.set(key, {
        bindingId: binding.bindingId,
        userId,
        role: binding.role,
        customRoleId: binding.customRoleId ?? null,
        scopeType: binding.scopeType,
        scopeId: binding.scopeId,
        actor: args.actor,
      });
      attached.push(binding.bindingId);
    }

    return { attached, duplicates };
  }

  /** Unreached here: this fake's ledger holds no writer for a grant. */
  async retireDirectoryGrants(): Promise<number> {
    return 0;
  }

  async findDirectoryCausedChanges(): Promise<[]> {
    return [];
  }

  /** Unreached here: this fake's ledger holds no shared-project grants. */
  async findLiveSharedProjectGrants(): Promise<[]> {
    return [];
  }

  async attachSharedProjectGrant(): Promise<never> {
    throw new Error("shared-project grants are not used by the invite scenarios");
  }

  async awaitSharedProjectGrants(): Promise<void> {}

  async revokeSharedProjectGrants(): Promise<string[]> {
    return [];
  }

  async revokeBindingsWhere(
    args: AuthzRevokeBindingsWhereInput,
  ): Promise<AuthzRevokeBindingsWhereOutput> {
    let removed = 0;
    for (const [key, binding] of this.bindings) {
      if (
        binding.userId === args.where.userId &&
        binding.scopeType === args.where.scopeType &&
        binding.scopeId === args.where.scopeId
      ) {
        this.bindings.delete(key);
        removed++;
      }
    }

    return removed;
  }

  revoke = unsupported<AuthzGrantsService["revoke"]>("revoke");
  offboard = unsupported<AuthzGrantsService["offboard"]>("offboard");
  invalidateOrganization =
    unsupported<AuthzGrantsService["invalidateOrganization"]>("invalidateOrganization");
  attachResourceGrant =
    unsupported<AuthzGrantsService["attachResourceGrant"]>("attachResourceGrant");
  revokeResourceGrants =
    unsupported<AuthzGrantsService["revokeResourceGrants"]>("revokeResourceGrants");
  changeBindingRole = unsupported<AuthzGrantsService["changeBindingRole"]>("changeBindingRole");
  revokeBindings = unsupported<AuthzGrantsService["revokeBindings"]>("revokeBindings");
  offboardMember = unsupported<AuthzGrantsService["offboardMember"]>("offboardMember");
  defineRole = unsupported<AuthzGrantsService["defineRole"]>("defineRole");
  deleteRole = unsupported<AuthzGrantsService["deleteRole"]>("deleteRole");
  createBinding = unsupported<AuthzGrantsService["createBinding"]>("createBinding");
  updateBinding = unsupported<AuthzGrantsService["updateBinding"]>("updateBinding");
  deleteBinding = unsupported<AuthzGrantsService["deleteBinding"]>("deleteBinding");
  applyMemberBindings =
    unsupported<AuthzGrantsService["applyMemberBindings"]>("applyMemberBindings");
  listGrants = unsupported<AuthzGrantsService["listGrants"]>("listGrants");
  getGrant = unsupported<AuthzGrantsService["getGrant"]>("getGrant");
  createGrant = unsupported<AuthzGrantsService["createGrant"]>("createGrant");
  changeGrantRole = unsupported<AuthzGrantsService["changeGrantRole"]>("changeGrantRole");
  revokeGrant = unsupported<AuthzGrantsService["revokeGrant"]>("revokeGrant");
}

function authzApiFromFake(grants: FakeAuthzGrantsService): AuthzApi {
  return createApiFixture<AuthzApi>({
    attachBindings: (input) => grants.attachBindings(input),
    revokeBindingsWhere: (input) => grants.revokeBindingsWhere(input),
    setBillingRole: (input) => grants.setBillingRole(input),
  });
}

/** Seeds the fake repository with one invite row. */
export type SeedInvite = OrganizationInvite;

/**
 * The invitation rows, the memberships an acceptance writes, and the handful of organization
 * facts the four services under test read — all in one Map/Set-backed store per test.
 */
export class FakeOrganizationInviteRepository implements OrganizationInviteRepository {
  private readonly invitesById = new Map<string, OrganizationInvite>();
  private readonly memberships = new Set<string>();
  private readonly organizations = new Map<string, Organization>();
  private adminEmailsByOrganization = new Map<string, string[]>();
  private nextId = 1;

  seedAdminEmails({ organizationId, emails }: { organizationId: string; emails: string[] }): void {
    this.adminEmailsByOrganization.set(organizationId, emails);
  }

  seedInvite(invite: SeedInvite): void {
    this.invitesById.set(invite.id, invite);
  }

  seedOrganization(organization: Organization): void {
    this.organizations.set(organization.id, organization);
  }

  seedMembership({ userId, organizationId }: { userId: string; organizationId: string }): void {
    this.memberships.add(`${userId}:${organizationId}`);
  }

  getInvite(inviteId: string): OrganizationInvite | undefined {
    return this.invitesById.get(inviteId);
  }

  allInvites(): OrganizationInvite[] {
    return Array.from(this.invitesById.values());
  }

  hasMembershipState({
    userId,
    organizationId,
  }: {
    userId: string;
    organizationId: string;
  }): boolean {
    return this.memberships.has(`${userId}:${organizationId}`);
  }

  async withTransaction<T>(
    write: (transaction: OrganizationInviteRepository) => Promise<T>,
  ): Promise<T> {
    return write(this);
  }

  async claimInviteForAcceptance({
    inviteId,
    organizationId,
    inviteCode,
    acceptedByUserId,
  }: {
    inviteId: string;
    organizationId: string;
    inviteCode: string;
    acceptedByUserId: string;
    acceptedViaIdentifierId: string | null;
  }): Promise<number> {
    const invite = this.invitesById.get(inviteId);
    const notExpired =
      invite?.expiration === null ||
      (invite?.expiration?.epochMilliseconds ?? 0) > nowInstant().epochMilliseconds;
    if (!invite) return 0;
    const matches = invite.organizationId === organizationId && invite.inviteCode === inviteCode;
    if (!matches || invite.status !== "PENDING" || !notExpired) {
      return 0;
    }

    this.invitesById.set(inviteId, {
      ...invite,
      status: "ACCEPTED",
      acceptedByUserId,
    });

    return 1;
  }

  async addMembership({
    userId,
    organizationId,
  }: {
    userId: string;
    organizationId: string;
    role: OrganizationUserRole;
  }): Promise<void> {
    this.memberships.add(`${userId}:${organizationId}`);
  }

  async getInviteStatus({ inviteId }: { inviteId: string }): Promise<{ status: string }> {
    const invite = this.invitesById.get(inviteId);
    if (!invite) throw new InviteNotFoundError();

    return { status: invite.status };
  }

  async hasMembership({
    userId,
    organizationId,
  }: {
    userId: string;
    organizationId: string;
  }): Promise<boolean> {
    return this.memberships.has(`${userId}:${organizationId}`);
  }

  async getOrganization({ organizationId }: { organizationId: string }): Promise<Organization> {
    const organization = this.organizations.get(organizationId);
    if (!organization) throw new OrganizationNotFoundError();

    return organization;
  }

  async createPendingInvite(input: WriteInviteInput): Promise<OrganizationInvite> {
    const invite: OrganizationInvite = {
      id: `invite-${this.nextId++}`,
      email: input.email,
      inviteCode: input.inviteCode,
      expiration: input.expiration,
      status: "PENDING",
      organizationId: input.organizationId,
      teamIds: input.teamIds,
      teamAssignments: (input.teamAssignments as OrganizationInvite["teamAssignments"]) ?? null,
      role: input.role,
      requestedBy: input.requestedBy ?? null,
      subscriptionId: null,
      acceptedByUserId: null,
      acceptedViaIdentifierId: null,
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    };
    this.invitesById.set(invite.id, invite);

    return invite;
  }

  async createPaymentPendingInvite(
    input: WriteInviteInput & { subscriptionId: string },
  ): Promise<OrganizationInvite> {
    const invite: OrganizationInvite = {
      id: `invite-${this.nextId++}`,
      email: input.email,
      inviteCode: input.inviteCode,
      expiration: input.expiration,
      status: "PAYMENT_PENDING",
      organizationId: input.organizationId,
      teamIds: input.teamIds,
      teamAssignments: (input.teamAssignments as OrganizationInvite["teamAssignments"]) ?? null,
      role: input.role,
      requestedBy: input.requestedBy ?? null,
      subscriptionId: input.subscriptionId,
      acceptedByUserId: null,
      acceptedViaIdentifierId: null,
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    };
    this.invitesById.set(invite.id, invite);

    return invite;
  }

  async deletePaymentPendingInvites({
    organizationId,
    subscriptionIds,
  }: {
    organizationId: string;
    subscriptionIds: readonly string[];
  }): Promise<number> {
    const held = Array.from(this.invitesById.values()).filter(
      (invite) =>
        invite.organizationId === organizationId &&
        invite.status === "PAYMENT_PENDING" &&
        invite.subscriptionId !== null &&
        subscriptionIds.includes(invite.subscriptionId),
    );
    for (const invite of held) this.invitesById.delete(invite.id);
    return held.length;
  }

  async findPaymentPendingInvites({
    subscriptionId,
    organizationId,
  }: {
    subscriptionId: string;
    organizationId: string;
  }): Promise<InviteWithOrganization[]> {
    return Array.from(this.invitesById.values())
      .filter(
        (invite) =>
          invite.subscriptionId === subscriptionId &&
          invite.organizationId === organizationId &&
          invite.status === "PAYMENT_PENDING",
      )
      .map((invite) => ({
        ...invite,
        organization: this.organizations.get(invite.organizationId) ?? null,
      }));
  }

  async approvePaymentPendingInvite({
    inviteId,
    organizationId,
    expiration,
  }: {
    inviteId: string;
    organizationId: string;
    expiration: Instant;
  }): Promise<OrganizationInvite> {
    const invite = this.invitesById.get(inviteId);
    if (!invite || invite.organizationId !== organizationId) {
      throw new Error("fake: invite not found for approvePaymentPendingInvite");
    }
    const updated: OrganizationInvite = { ...invite, status: "PENDING", expiration };
    this.invitesById.set(inviteId, updated);

    return updated;
  }

  async getInviteByCodeWithOrganization({
    inviteCode,
  }: {
    inviteCode: string;
  }): Promise<InviteWithOrganization> {
    const invite = Array.from(this.invitesById.values()).find(
      (candidate) => candidate.inviteCode === inviteCode,
    );
    if (!invite) throw new InviteNotFoundError("Invitation not found");

    return { ...invite, organization: this.organizations.get(invite.organizationId) ?? null };
  }

  async getInviteLandingByCode({
    inviteCode,
  }: {
    inviteCode: string;
  }): Promise<InviteWithOrganizationAndRequester> {
    const invite = await this.getInviteByCodeWithOrganization({ inviteCode });
    return { ...invite, requestedByUser: null };
  }

  async findAdminEmails({ organizationId }: { organizationId: string }): Promise<string[]> {
    return this.adminEmailsByOrganization.get(organizationId) ?? [];
  }

  async hasOpenInviteForEmail({
    email,
    organizationId,
  }: {
    email: string;
    organizationId: string;
  }): Promise<boolean> {
    const now = nowInstant().epochMilliseconds;
    return Array.from(this.invitesById.values()).some(
      (invite) =>
        invite.organizationId === organizationId &&
        invite.email.toLowerCase() === email.trim().toLowerCase() &&
        (invite.status === "PENDING" || invite.status === "PAYMENT_PENDING") &&
        (invite.expiration === null || invite.expiration.epochMilliseconds > now),
    );
  }
  async hasPendingInviteForEmail({
    email,
    organizationId,
  }: {
    email: string;
    organizationId: string;
  }): Promise<boolean> {
    const now = nowInstant().epochMilliseconds;
    return Array.from(this.invitesById.values()).some(
      (invite) =>
        invite.organizationId === organizationId &&
        invite.email.toLowerCase() === email.trim().toLowerCase() &&
        invite.status === "PENDING" &&
        (invite.expiration === null || invite.expiration.epochMilliseconds > now),
    );
  }

  async deletePaymentPendingInvitesForEmail({
    email,
    organizationId,
  }: {
    email: string;
    organizationId: string;
  }): Promise<number> {
    const held = Array.from(this.invitesById.values()).filter(
      (invite) =>
        invite.organizationId === organizationId &&
        invite.email.toLowerCase() === email.trim().toLowerCase() &&
        invite.status === "PAYMENT_PENDING",
    );
    for (const invite of held) this.invitesById.delete(invite.id);
    return held.length;
  }

  findMemberEmails =
    unsupported<OrganizationInviteRepository["findMemberEmails"]>("findMemberEmails");
  findTeamIdsInOrganization = unsupported<
    OrganizationInviteRepository["findTeamIdsInOrganization"]
  >("findTeamIdsInOrganization");
  findCustomRolePermissions = unsupported<
    OrganizationInviteRepository["findCustomRolePermissions"]
  >("findCustomRolePermissions");
  getOrganizationWithMembers = unsupported<
    OrganizationInviteRepository["getOrganizationWithMembers"]
  >("getOrganizationWithMembers");
  findPersonalTeamsInScopes = unsupported<
    OrganizationInviteRepository["findPersonalTeamsInScopes"]
  >("findPersonalTeamsInScopes");
  findListableInvites =
    unsupported<OrganizationInviteRepository["findListableInvites"]>("findListableInvites");
  findAllInvites = unsupported<OrganizationInviteRepository["findAllInvites"]>("findAllInvites");
  revokeOpenInvite =
    unsupported<OrganizationInviteRepository["revokeOpenInvite"]>("revokeOpenInvite");
  async getInviteWithOrganization({
    inviteId,
    organizationId,
  }: {
    inviteId: string;
    organizationId: string;
  }): Promise<InviteWithOrganization> {
    const invite = this.invitesById.get(inviteId);
    if (!invite || invite.organizationId !== organizationId) {
      throw new InviteNotFoundError("Invitation not found");
    }

    return { ...invite, organization: this.organizations.get(invite.organizationId) ?? null };
  }

  rotateInviteCode =
    unsupported<OrganizationInviteRepository["rotateInviteCode"]>("rotateInviteCode");

  async extendInviteExpiration({
    inviteId,
    organizationId,
    expiration,
  }: {
    inviteId: string;
    organizationId: string;
    expiration: Instant;
  }): Promise<number> {
    const invite = this.invitesById.get(inviteId);
    if (!invite || invite.organizationId !== organizationId || invite.status !== "PENDING") {
      return 0;
    }
    this.invitesById.set(inviteId, { ...invite, expiration });

    return 1;
  }
  findProjectSlugsForTeams = unsupported<OrganizationInviteRepository["findProjectSlugsForTeams"]>(
    "findProjectSlugsForTeams",
  );
  findProjectSlugsInOrganization = unsupported<
    OrganizationInviteRepository["findProjectSlugsInOrganization"]
  >("findProjectSlugsInOrganization");
  findPendingInvitesForAddress = unsupported<
    OrganizationInviteRepository["findPendingInvitesForAddress"]
  >("findPendingInvitesForAddress");
  findOpenInvitesForAddress = unsupported<
    OrganizationInviteRepository["findOpenInvitesForAddress"]
  >("findOpenInvitesForAddress");
  findOldestPendingInviteForAddress = unsupported<
    OrganizationInviteRepository["findOldestPendingInviteForAddress"]
  >("findOldestPendingInviteForAddress");
  async getPendingInviteForEmail({
    organizationId,
    email,
  }: {
    organizationId: string;
    email: string;
  }): Promise<OrganizationInvite> {
    const address = email.trim().toLowerCase();
    const pending = Array.from(this.invitesById.values()).find(
      (invite) =>
        invite.organizationId === organizationId &&
        invite.status === "PENDING" &&
        invite.email.trim().toLowerCase() === address,
    );
    if (!pending) throw new InviteNotFoundError();

    return pending;
  }
}

/** All roles named are assignable, unless a test seeds a narrower answer. */
export class FakeRoleService implements Pick<RoleApi, "filterAssignableRoles"> {
  constructor(private readonly assignableRoleIds: Set<string> | null = null) {}

  async filterAssignableRoles({ roleIds }: { roleIds: string[] }): Promise<string[]> {
    if (this.assignableRoleIds === null) {
      return roleIds;
    }

    return roleIds.filter((id) => this.assignableRoleIds!.has(id));
  }
}

/** A per-key sliding window, close enough to the real limiter to test the throttle honestly. */
export class FakeInviteRateLimit implements OrganizationInviteRateLimitRepository {
  private readonly sends = new Map<string, number[]>();

  async limit({
    key,
    windowSeconds,
    max,
    count = 1,
  }: {
    key: string;
    windowSeconds: number;
    max: number;
    count?: number;
  }): Promise<{ allowed: boolean; resetAt: number }> {
    const now = Date.now();
    const windowMs = windowSeconds * 1000;
    const recent = (this.sends.get(key) ?? []).filter((sentAt) => now - sentAt < windowMs);
    // The Redis adapter increments before it decides, so a refused attempt spends too.
    this.sends.set(key, [...recent, ...Array.from({ length: count }, () => now)]);

    if (recent.length + count <= max) {
      return { allowed: true, resetAt: now + windowMs };
    }

    return { allowed: false, resetAt: (recent[0] ?? now) + windowMs };
  }
}

export function makeOrganization(overrides: Partial<Organization> = {}): Organization {
  return {
    id: "org-1",
    name: "Acme",
    phoneNumber: null,
    slug: "acme",
    createdAt: nowInstant(),
    updatedAt: nowInstant(),
    usageSpendingMaxLimit: null,
    maxSessionDurationDays: 30,
    mfaRequired: false,
    signupData: null,
    signedDPA: false,
    elasticsearchNodeUrl: null,
    elasticsearchApiKey: null,
    useCustomElasticsearch: false,
    s3Endpoint: null,
    s3AccessKeyId: null,
    s3SecretAccessKey: null,
    s3Bucket: null,
    useCustomS3: false,
    sentPlanLimitAlert: null,
    ssoDomain: null,
    ssoProvider: null,
    domainJoin: "NONE",
    joinDomains: [],
    presenceEnabled: false,
    traceSharingEnabled: false,
    supportContact: null,
    primaryIntent: null,
    promoCode: null,
    stripeCustomerId: null,
    currency: "USD",
    ...overrides,
  } as Organization;
}

export function makeInvite(overrides: Partial<OrganizationInvite> = {}): OrganizationInvite {
  return {
    id: "invite-seed-1",
    email: "sam@acme.com",
    inviteCode: "code-seed-1",
    expiration: nowInstant().add({ milliseconds: 86_400_000 }),
    status: "PENDING",
    organizationId: "org-1",
    teamIds: "team-1",
    teamAssignments: null,
    role: "MEMBER",
    requestedBy: "user-inviter",
    subscriptionId: null,
    acceptedByUserId: null,
    acceptedViaIdentifierId: null,
    createdAt: nowInstant(),
    updatedAt: nowInstant(),
    ...overrides,
  } as OrganizationInvite;
}

/** No seats port composed: every organization is unlimited unless a test overrides it. */
export class FakeSeatCensus implements OrganizationInviteSeatCensus {
  constructor(
    private readonly fullMembers = 0,
    private readonly liteMembers = 0,
  ) {}

  async getMemberCount(): Promise<number> {
    return this.fullMembers;
  }

  async getMembersLiteCount(): Promise<number> {
    return this.liteMembers;
  }

  isViewOnlyCustomRole(): boolean {
    return true;
  }

  withSeatLock<T>({
    work,
  }: {
    work: (lease: { assertHeld(): Promise<void> }) => Promise<T>;
  }): Promise<T> {
    return work({ assertHeld: async () => {} });
  }
}

/** An unlimited plan, unless a test builds its own `Plan`. */
export function makePlanProvider(plan: Partial<Plan> = {}): PlanProvider {
  const resolved: Plan = {
    planSource: "free",
    type: "free",
    name: "Free",
    free: true,
    maxMembers: 1_000_000,
    maxMembersLite: 1_000_000,
    maxMembersDeveloper: 0,
    maxMessagesPerMonth: 1_000_000,
    canPublish: true,
    prices: { USD: 0, EUR: 0 },
    ...plan,
  };

  return { getActivePlan: async () => resolved };
}

/** Records every invite email this fake was asked to send, never actually sending anything. */
export class FakeInviteMail implements OrganizationInviteMail {
  readonly sentInvites: { email: string; acceptInviteUrl: string }[] = [];
  readonly sentReRequests: { adminEmail: string; invitedEmail: string }[] = [];

  async sendInvite(input: Parameters<OrganizationInviteMail["sendInvite"]>[0]): Promise<void> {
    this.sentInvites.push({ email: input.email, acceptInviteUrl: input.acceptInviteUrl });
  }

  async sendInviteReRequest(
    input: Parameters<OrganizationInviteMail["sendInviteReRequest"]>[0],
  ): Promise<void> {
    this.sentReRequests.push({ adminEmail: input.adminEmail, invitedEmail: input.invitedEmail });
  }
}

/**
 * A full `InviteServiceDependencies` wired to in-memory fakes, so a test only overrides the
 * one or two collaborators its guarantee actually reaches.
 */
export function makeInviteDeps(
  overrides: Omit<Partial<InviteServiceDependencies>, "grants"> & {
    grants?: FakeAuthzGrantsService | AuthzApi;
  } = {},
): InviteServiceDependencies {
  const grants = overrides.grants ?? new FakeAuthzGrantsService();
  return {
    invites: new FakeOrganizationInviteRepository(),
    seats: new FakeSeatCensus(),
    plans: makePlanProvider(),
    roles: new FakeRoleService(),
    throttle: InviteSendThrottleService.create(new FakeInviteRateLimit()),
    baseHost: "https://app.langwatch.ai",
    ...overrides,
    grants: grants instanceof FakeAuthzGrantsService ? authzApiFromFake(grants) : grants,
  };
}

export type { OrganizationUser, InviteWithRequester };
