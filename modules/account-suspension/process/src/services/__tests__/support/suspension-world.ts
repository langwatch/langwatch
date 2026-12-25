/** A small in-memory world of the owners a suspension calls, each behind its `*Api` fixture. */
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuditLogApi, AuditLogEntry } from "@langwatch/audit-log-contract";
import type { AuthApi } from "@langwatch/auth-contract";
import type { AutomationApi } from "@langwatch/automation-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import {
  CannotDisableLastAdminError,
  MemberNotFoundError,
  MemberSeatLimitReachedError,
  type OrganizationApi,
  type OrganizationRestMemberSummary,
  SeatChangeBusyError,
} from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal, type Instant } from "@langwatch/time";
import {
  UserNotFoundError,
  UserSuspendedError,
  type UserApi,
  type UserProfile,
} from "@langwatch/user-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import { MemoryAccountSuspensionRepository } from "../../../repositories/memory/memory.account-suspension.repository.ts";
import { AccountSuspensionService } from "../../account-suspension.service.ts";

const T0 = Temporal.Instant.fromEpochMilliseconds(1_800_000_000_000);

type WorldUser = {
  id: string;
  email: string;
  deactivatedAt: Instant | null;
  held: boolean;
  heldBy?: string;
};
type Membership = { organizationId: string; userId: string; disabledAt: Instant | null };

export class SuspensionWorld {
  readonly users = new Map<string, WorldUser>();
  readonly operators = new Set<string>();
  readonly organizations = new Map<string, string>();
  readonly memberships: Membership[] = [];
  readonly projects = new Map<string, string[]>();
  readonly apiKeys: {
    id: string;
    userId: string | null;
    organizationId: string;
    revoked: boolean;
  }[] = [];
  readonly virtualKeys: {
    organizationId: string;
    revoked: boolean;
    createdById?: string;
    principalUserId?: string;
  }[] = [];
  /** Each project's legacy key: live until a suspension retires it. */
  readonly legacyKeys = new Map<string, "live" | "retired">();
  readonly triggers: { projectId: string; active: boolean }[] = [];
  readonly runners = new Map<string, "running" | "stopped">();
  readonly signedIn = new Set<string>();
  readonly audit: AuditLogEntry[] = [];
  /** Who each deactivation was recorded under, in order. */
  readonly deactivatedBy: { id: string; actor: { type: string; id: string | null } }[] = [];
  /** Owner operations that throw, by name, to model a failed step. */
  readonly failing = new Set<string>();
  /** Runs once just before the named owner call takes effect, to model a race with it. */
  readonly before = new Map<string, () => Promise<void>>();
  /** Every line the service logged, read back by level and message. */
  readonly log = createTestLogger();
  /** Organizations that refuse to take a membership back (no free seat). */
  readonly seatless = new Set<string>();
  /** Organizations whose seat lease another change holds: a retryable refusal. */
  readonly busy = new Set<string>();
  /** Accounts whose sign-up review still waits on staff (ADR-223); staff accepting clears one. */
  readonly waitingOnReview = new Set<string>();
  /** Accounts holding a seat in a paying organization: the sign-up gate never holds them. */
  readonly payingMembers = new Set<string>();
  /** Organizations on a paid plan, whose enabled seats a suspension preview names. */
  readonly paidOrganizations = new Set<string>();
  readonly repository = MemoryAccountSuspensionRepository.create();
  #clock = T0;
  #ids = 0;

  addUser(id: string, { operator = false } = {}): this {
    this.users.set(id, { id, email: `${id}@example.test`, deactivatedAt: null, held: false });
    if (operator) this.operators.add(id);
    this.signedIn.add(id);
    return this;
  }

  addOrganization(
    id: string,
    { members, projects = [] }: { members: string[]; projects?: string[] },
  ): this {
    this.organizations.set(id, `${id} name`);
    for (const userId of members)
      this.memberships.push({ organizationId: id, userId, disabledAt: null });
    this.projects.set(id, projects);
    for (const projectId of projects) {
      this.runners.set(projectId, "running");
      this.legacyKeys.set(projectId, "live");
    }
    return this;
  }

  membershipOf(organizationId: string, userId: string): Membership {
    const found = this.memberships.find(
      (row) => row.organizationId === organizationId && row.userId === userId,
    );
    if (!found) throw new Error(`no membership ${organizationId}/${userId}`);
    return found;
  }

  tick(ms: number): void {
    this.#clock = this.#clock.add({ milliseconds: ms });
  }

  now(): Instant {
    return this.#clock;
  }

  service(): AccountSuspensionService {
    return AccountSuspensionService.create({
      suspensions: this.repository,
      auth: this.auth(),
      users: this.userApi(),
      organizations: this.organizationApi(),
      projects: createApiFixture<ProjectApi>({
        listIdsByOrganization: async ({ organizationId }) =>
          this.projects.get(organizationId) ?? [],
      }),
      apiKeys: createApiFixture<ApiKeyApi>({
        revokeForSuspension: async ({ userId, organizationIds }) => {
          this.#fail("apiKeys");
          const hit = this.apiKeys.filter(
            (key) =>
              !key.revoked &&
              (key.userId === userId || organizationIds.includes(key.organizationId)),
          );
          for (const key of hit) key.revoked = true;
          return { revoked: hit.length };
        },
        revokeLegacyProjectKeys: async ({ projectIds }) => {
          this.#fail("legacyKeys");
          const hit = projectIds.filter((id) => this.legacyKeys.get(id) === "live");
          for (const id of hit) this.legacyKeys.set(id, "retired");
          return { revoked: hit.length };
        },
      }),
      gateway: createApiFixture<GatewayApi>({
        revokeOrganizationVirtualKeys: async ({ organizationId }) => {
          this.#fail("virtualKeys");
          const hit = this.virtualKeys.filter(
            (key) => key.organizationId === organizationId && !key.revoked,
          );
          for (const key of hit) key.revoked = true;
          return { revoked: hit.length };
        },
        revokeVirtualKeysOfUser: async ({ organizationIds, userId }) => {
          this.#fail("attributedVirtualKeys");
          const hit = this.virtualKeys.filter(
            (key) =>
              !key.revoked &&
              organizationIds.includes(key.organizationId) &&
              (key.createdById === userId || key.principalUserId === userId),
          );
          for (const key of hit) key.revoked = true;
          return { revoked: hit.length };
        },
      }),
      automation: createApiFixture<AutomationApi>({
        deactivateProjectTriggers: async ({ projectIds }) => {
          const hit = this.triggers.filter(
            (trigger) => trigger.active && projectIds.includes(trigger.projectId),
          );
          for (const trigger of hit) trigger.active = false;
          return { deactivated: hit.length };
        },
      }),
      workflows: createApiFixture<WorkflowApi>({
        listRunningRunners: async ({ projectIds }) => ({
          projectIds: projectIds.filter((id) => this.runners.get(id) === "running"),
          configured: true,
        }),
        stopProjectRunners: async ({ projectIds }) => {
          await this.#before("runners");
          const hit = projectIds.filter((id) => this.runners.get(id) === "running");
          for (const id of hit) this.runners.set(id, "stopped");
          return { stopped: hit.length, configured: true };
        },
        resumeProjectRunners: async ({ projectIds }) => {
          const hit = projectIds.filter((id) => this.runners.get(id) === "stopped");
          for (const id of hit) this.runners.set(id, "running");
          return { resumed: hit.length, configured: true };
        },
      }),
      auditLog: createApiFixture<AuditLogApi>({
        record: async (entry) => {
          this.#fail("audit");
          this.audit.push(entry);
          return { id: `audit_${this.audit.length}`, occurredAt: this.#clock.epochMilliseconds };
        },
      }),
      now: () => this.#clock,
      newId: () => `suspension_${++this.#ids}`,
      logger: this.log.logger,
    });
  }

  #fail(name: string): void {
    if (this.failing.has(name)) throw new Error(`${name} is down`);
  }

  /** Every member is an administrator here, so the last enabled one cannot be disabled. */
  #isLastActive(organizationId: string, userId: string): boolean {
    return !this.memberships.some(
      (row) =>
        row.organizationId === organizationId && row.userId !== userId && row.disabledAt === null,
    );
  }

  async #before(name: string): Promise<void> {
    const race = this.before.get(name);
    this.before.delete(name);
    await race?.();
  }

  private auth(): Pick<AuthApi, "deactivateUser"> {
    return createApiFixture<AuthApi>({
      deactivateUser: async ({ id, actor }) => {
        const user = this.users.get(id);
        if (!user) throw new UserNotFoundError(id);
        this.deactivatedBy.push({ id, actor });
        await this.#before("deactivate");
        user.deactivatedAt = this.#clock;
        this.signedIn.delete(id);
        return profileOf(user);
      },
    });
  }

  private userApi(): Pick<UserApi, "findById" | "isOperator" | "setSuspensionHold" | "reactivate"> {
    return createApiFixture<UserApi>({
      findById: async ({ id }) => {
        const user = this.users.get(id);
        return user ? profileOf(user) : null;
      },
      isOperator: async ({ userId }) => {
        this.#fail("isOperator");
        return this.operators.has(userId);
      },
      setSuspensionHold: async ({ id, held, suspensionId, from }) => {
        const user = this.users.get(id);
        if (!user) throw new UserNotFoundError(id);
        if (held) await this.#before("hold");
        if (!held) await this.#before("release");
        if (held && from !== undefined && user.heldBy !== from) return;
        if (held) {
          user.held = true;
          user.heldBy = suspensionId;
        } else if (user.heldBy === undefined || user.heldBy === suspensionId) {
          user.held = false;
          user.heldBy = undefined;
        }
      },
      reactivate: async ({ id }) => {
        const user = this.users.get(id);
        if (!user) throw new UserNotFoundError(id);
        if (user.held) throw new UserSuspendedError(id);
        user.deactivatedAt = null;
        return profileOf(user);
      },
    });
  }

  private organizationApi(): Pick<
    OrganizationApi,
    | "organizationIdsForMember"
    | "listMembers"
    | "getMember"
    | "findProvisioningSummary"
    | "setMemberDisabled"
    | "findSignUpReviews"
    | "isUnderReview"
    | "findPaidSeats"
  > {
    return createApiFixture<OrganizationApi>({
      findPaidSeats: async ({ userId }) => {
        this.#fail("paidSeats");
        return this.memberships
          .filter((row) => row.userId === userId && row.disabledAt === null)
          .filter((row) => this.paidOrganizations.has(row.organizationId))
          .map((row) => ({
            organizationId: row.organizationId,
            organizationName: this.organizations.get(row.organizationId) ?? row.organizationId,
          }));
      },
      isUnderReview: async ({ userId }) =>
        this.waitingOnReview.has(userId) && !this.payingMembers.has(userId),
      findSignUpReviews: async ({ userIds }) =>
        userIds.map((userId) => ({
          userId,
          screeningId: "screening_1",
          decision: "refuse" as const,
          underReview: this.waitingOnReview.has(userId),
          review: this.waitingOnReview.has(userId) ? null : ("accepted" as const),
        })),
      organizationIdsForMember: async ({ userId }) => {
        this.#fail("standing");
        await this.#before("standing");
        return this.memberships
          .filter((row) => row.userId === userId)
          .map((row) => row.organizationId);
      },
      getMember: async ({ organizationId, userId }) => {
        const row = this.memberships.find(
          (member) => member.organizationId === organizationId && member.userId === userId,
        );
        if (!row) throw new MemberNotFoundError(userId);
        return {
          ...summaryOf(row, this.users.get(userId)?.email ?? null, this.#clock),
          teams: [],
        };
      },
      listMembers: async ({ organizationId, limit }) => {
        const members = this.memberships
          .filter((row) => row.organizationId === organizationId)
          .map((row) => summaryOf(row, this.users.get(row.userId)?.email ?? null, this.#clock));
        return { members: members.slice(0, limit), totalCount: members.length };
      },
      findProvisioningSummary: async (organizationId) => {
        const name = this.organizations.get(organizationId);
        return name ? { id: organizationId, name, slug: organizationId, createdAt: T0 } : null;
      },
      setMemberDisabled: async ({ organizationId, userId, disabled }) => {
        this.#fail("memberships");
        if (!disabled && this.seatless.has(organizationId)) {
          throw new MemberSeatLimitReachedError();
        }
        if (!disabled && this.busy.has(organizationId)) throw new SeatChangeBusyError();
        if (disabled) await this.#before("memberships");
        if (disabled) await this.#before(`memberships:${organizationId}`);
        if (disabled && this.#isLastActive(organizationId, userId)) {
          throw new CannotDisableLastAdminError();
        }
        this.membershipOf(organizationId, userId).disabledAt = disabled ? this.#clock : null;
      },
    });
  }
}

function profileOf(user: WorldUser): UserProfile {
  const at = new Date(T0.epochMilliseconds);
  return {
    id: user.id,
    name: user.id,
    email: user.email,
    emailVerified: true,
    image: null,
    pendingSsoSetup: false,
    createdAt: at,
    updatedAt: at,
    lastLoginAt: null,
    deactivatedAt: user.deactivatedAt ? new Date(user.deactivatedAt.epochMilliseconds) : null,
  };
}

function summaryOf(
  row: Membership,
  email: string | null,
  at: Instant,
): OrganizationRestMemberSummary {
  return {
    userId: row.userId,
    organizationId: row.organizationId,
    role: "ADMIN",
    disabledAt: row.disabledAt,
    createdAt: at,
    updatedAt: at,
    user: { id: row.userId, name: row.userId, email },
  };
}
