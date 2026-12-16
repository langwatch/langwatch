/**
 * The seat a membership write takes or leaves (specs/licensing/seat-rotation.feature): what an
 * enable or a role change does to it, and the people waiting who take a freed full seat.
 */
import { SYSTEM_ACTORS } from "@langwatch/authorization";
import { newAuthzGrantId, type AuthzGrantCaller } from "@langwatch/authz-contract";
import { createLogger } from "@langwatch/observability";
import type { OrganizationUserRole } from "@langwatch/organization-contract";

import type { OrganizationMembershipRepository } from "../repositories/organization-membership.repository.ts";
import type { SeatLease } from "../repositories/organization-seat.repository.ts";
import type { SeatTransition } from "../repositories/seat-hold.repository.ts";
import type { SeatRequestRepository } from "../repositories/seat-request.repository.ts";
import { assertSeatFree } from "../rules/payment-hold.rules.ts";
import { roleChangeSeatMove } from "../rules/seat-role-change.rules.ts";
import type {
  OrganizationAdmissions,
  OrganizationMemberAdmissionService,
} from "./organization-member-admission.service.ts";
import type {
  OrganizationGrantCache,
  OrganizationSeatRevocationNotice,
} from "./organization-member-role.service.ts";
import type {
  OrganizationPlanUser,
  OrganizationSeatLicense,
} from "./organization-seat-license.service.ts";
import type {
  SeatHoldCheckFailure,
  SeatHoldCheckOutcome,
  SeatHoldService,
} from "./seat-hold.service.ts";

type OrganizationMemberSeatDependencies = {
  repository: OrganizationMembershipRepository;
  seats: OrganizationSeatLicense;
  seatNotices: OrganizationSeatRevocationNotice;
  grantCache: OrganizationGrantCache;
  seatHolds: SeatHoldService;
  admission: Pick<OrganizationMemberAdmissionService, "deleteMember" | "admitHeldForLite">;
  admissions: OrganizationAdmissions;
  /** The person's seat request, closed once they hold the seat or leave (seat-requests.feature). */
  seatRequests: Pick<SeatRequestRepository, "findForUser" | "resolve" | "settleSeat">;
};

const logger = createLogger("langwatch:organization:member-seats");

/** Unfinished admissions one seat hold check finishes at most. */
const UNFINISHED_ADMISSIONS_PER_CHECK = 100;

export class OrganizationMemberSeatService {
  static create(dependencies: OrganizationMemberSeatDependencies): OrganizationMemberSeatService {
    return new OrganizationMemberSeatService(dependencies);
  }

  private constructor(private readonly dependencies: OrganizationMemberSeatDependencies) {}

  private get repo(): OrganizationMembershipRepository {
    return this.dependencies.repository;
  }

  /**
   * Enables a member under the seat lease; answers true when they were waiting for a full seat
   * and were admitted, which is the whole enable. A person held for a Lite Member seat takes one
   * with its Viewer grant (seat-limit-at-provisioning.feature).
   */
  async enableUnderSeatLease({
    organizationId,
    userId,
    actingUser,
    lease,
  }: {
    organizationId: string;
    userId: string;
    actingUser?: OrganizationPlanUser | null;
    lease: SeatLease;
  }): Promise<boolean> {
    const actingUserId = actingUser?.id ?? null;
    if (await this.dependencies.seatHolds.isWaiting({ organizationId, userId })) {
      const admitted = await this.admitWaitingMember({
        organizationId,
        userId,
        actingUserId,
        caller: { type: "system" },
        lease,
      });
      if (admitted) return true;
      const limit = await this.dependencies.seats.checkLimit({
        organizationId,
        resource: "members",
        user: actingUser ?? undefined,
      });
      assertSeatFree({ ...limit, allowed: false });
    }
    const seat = await this.seatOnEnable({
      organizationId,
      userId,
      actingUser: actingUser ?? undefined,
    });
    await lease.assertHeld();
    const { admission, seatNotices } = this.dependencies;
    if (await admission.admitHeldForLite({ organizationId, userId, actingUserId })) {
      seatNotices.memberAdmitted({
        organizationId,
        userId,
        role: "EXTERNAL",
        via: "seat_admission",
      });
      return false;
    }
    await this.repo.setMemberDisabled({
      organizationId,
      userId,
      disabled: false,
      seat,
      actorUserId: actingUserId,
    });
    return false;
  }

  /**
   * The seat an enable takes, checked against the member's pool: a full member takes their hold
   * back or a free full seat, a Lite Member a free Lite seat, a Developer or Billing-only member
   * no capped seat.
   */
  async seatOnEnable({
    organizationId,
    userId,
    actingUser,
  }: {
    organizationId: string;
    userId: string;
    actingUser: OrganizationPlanUser | undefined;
  }): Promise<SeatTransition> {
    const { seatHolds, seats } = this.dependencies;
    const [standing] = await this.repo.findSeatStandings({ organizationId, userId });
    // An unread standing is checked as a full seat, the strictest pool.
    const type = standing
      ? await seatHolds.memberTypeOf({ organizationId, userId, standing })
      : "FullMember";
    const takesHoldBack =
      type === "FullMember" && (await seatHolds.hasLiveHold({ organizationId, userId }));
    if (type !== "Developer" && type !== "BillingOnly" && !takesHoldBack) {
      const result = await seats.checkLimit({
        organizationId,
        resource: type === "FullMember" ? "members" : "membersLite",
        user: actingUser,
      });
      assertSeatFree(result);
    }
    if (!standing || standing.disabledAt === null || type !== "FullMember") {
      return { kind: "unchanged" };
    }
    return seatHolds.takeOf({ organizationId, userId });
  }

  /**
   * What a role change does to the seat, refused when the plan has no seat for it. A person
   * taking back their own held seat is not asked for a second one.
   */
  async seatOnRoleChange(input: {
    organizationId: string;
    userId: string;
    active: boolean;
    oldRole: OrganizationUserRole;
    oldPermissions: string[] | undefined;
    /** A Billing-only member holds no seat now, so any role it moves to is metered (ADR-205). */
    oldBillingOnly?: boolean;
    role: OrganizationUserRole;
    planUser: OrganizationPlanUser | undefined;
  }): Promise<SeatTransition> {
    const { organizationId, userId } = input;
    const seat = await this.transitionOnRoleChange(input);
    if (
      seat.kind !== "taken" ||
      !(await this.dependencies.seatHolds.hasLiveHold({ organizationId, userId }))
    ) {
      await this.dependencies.seats.assertRoleChangeAllowed({
        organizationId,
        currentRole: input.oldRole,
        userPermissions: input.oldPermissions,
        currentBillingOnly: input.oldBillingOnly ?? false,
        role: input.role,
        user: input.planUser,
      });
    }
    return seat;
  }

  /**
   * Removes a member and, when the seat frees at once and a full seat fits, gives it to the
   * person waiting the caller named. The removal stands even when the handover fails: the answer
   * says so, and the person keeps waiting for the next free seat.
   */
  async removeMember(params: {
    organizationId: string;
    userId: string;
    actingUserId: string | null;
    giveSeatToUserId?: string | null;
    caller: AuthzGrantCaller;
  }): Promise<{ seatGivenToUserId: string | null; seatHandoverFailed: boolean }> {
    const { organizationId, userId, actingUserId, giveSeatToUserId, caller } = params;
    await this.deleteMember({ organizationId, userId, actingUserId });
    if (!giveSeatToUserId) return { seatGivenToUserId: null, seatHandoverFailed: false };
    try {
      const admitted = await this.dependencies.seats.withSeat({
        organizationId,
        work: (lease) =>
          this.admitWaitingMember({
            organizationId,
            userId: giveSeatToUserId,
            actingUserId,
            caller,
            lease,
          }),
      });
      return { seatGivenToUserId: admitted ? giveSeatToUserId : null, seatHandoverFailed: false };
    } catch (error) {
      logger.error({ error, organizationId }, "seat handover after a removal failed");
      return { seatGivenToUserId: null, seatHandoverFailed: true };
    }
  }

  /**
   * Gives a full seat to a person admission left waiting, inside the caller's seat lease: their
   * membership becomes an enabled MEMBER. Answers false, changing nothing, when they no longer
   * wait or no full seat fits. A grant that fails after the enable is left for the hourly check.
   */
  async admitWaitingMember({
    organizationId,
    userId,
    actingUserId,
    caller,
    lease,
  }: {
    organizationId: string;
    userId: string;
    actingUserId: string | null;
    caller: AuthzGrantCaller;
    lease: SeatLease;
  }): Promise<boolean> {
    const { seatHolds, seats, seatNotices, grantCache } = this.dependencies;
    if (!(await seatHolds.isWaiting({ organizationId, userId }))) return false;
    if (!(await seatHolds.hasLiveHold({ organizationId, userId }))) {
      // An unpaid invoice's hold leaves them waiting, as a full plan does.
      const fit = await seats.checkLimit({ organizationId, resource: "members" });
      if (!fit.allowed) return false;
    }
    // One write turns the waiting row into an enabled MEMBER carrying its grant intent; the grant
    // needs a live membership, so it lands after, and an unfinished one resumes (ADR-129).
    const grantId = newAuthzGrantId();
    await lease.assertHeld();
    const enabled = await this.repo.admitWaitingMember({
      organizationId,
      userId,
      pendingAdmissionId: grantId,
      seat: await seatHolds.takeOf({ organizationId, userId }),
      actorUserId: actingUserId,
    });
    if (!enabled) return false;
    seatNotices.memberAdmitted({ organizationId, userId, role: "MEMBER", via: "seat_admission" });
    try {
      await this.finishAdmission({ organizationId, userId, grantId, actingUserId, caller });
    } catch (error) {
      logger.error(
        { error, organizationId, userId },
        "admitted member's grant failed; the seat hold check finishes it",
      );
      return true;
    }
    // The member is in from here: a failed notice or cache drop must not report the seat as lost.
    await Promise.all([
      seatNotices.memberEnabled({ organizationId, userId, enabledByUserId: actingUserId }),
      grantCache.invalidateOrganization({ organizationId }),
      this.closeSeatRequests({ organizationId, userId, actingUserId, status: "APPROVED" }),
    ]).catch((error: unknown) => {
      logger.error(
        { error, organizationId },
        "notice, cache drop or seat request close after admitting a member failed",
      );
    });
    return true;
  }

  /**
   * Removes a member; their open seat request closes with them, so an approval never invites
   * the address back. The removal stands even when the close fails.
   */
  async deleteMember(params: {
    organizationId: string;
    userId: string;
    actingUserId: string | null;
  }): Promise<void> {
    await this.dependencies.admission.deleteMember(params);
    await this.closeSeatRequests({ ...params, status: "DECLINED" }).catch((error: unknown) => {
      logger.error({ error, organizationId: params.organizationId }, "seat request close failed");
    });
  }

  /** A role change onto a full seat answers the person's open seat request; the role stands. */
  async closeOnFullSeat(input: {
    organizationId: string;
    userId: string;
    role: OrganizationUserRole;
    /** Who changed the role: the acting user, or the current user id a direct change names. */
    actingUser?: { id: string } | null;
    currentUserId?: string | null;
  }): Promise<void> {
    if (input.role !== "MEMBER" && input.role !== "ADMIN") return;
    const actingUserId = input.currentUserId ?? input.actingUser?.id ?? null;
    const close = { ...input, actingUserId, status: "APPROVED" as const };
    await this.closeSeatRequests(close).catch((error: unknown) => {
      logger.error({ error, organizationId: input.organizationId }, "seat request close failed");
    });
  }

  /**
   * Closes the person's open seat request in this organization, if they have one: approved once
   * they hold a full seat, its seat marked given, or declined once they left.
   */
  async closeSeatRequests({
    organizationId,
    userId,
    actingUserId,
    status,
  }: {
    organizationId: string;
    userId: string;
    actingUserId: string | null;
    status: "APPROVED" | "DECLINED";
  }): Promise<void> {
    const { seatRequests, seatHolds } = this.dependencies;
    const open = (await seatRequests.findForUser({ userId })).filter(
      (request) => request.organizationId === organizationId && request.status === "OPEN",
    );
    const at = seatHolds.now().epochMilliseconds;
    for (const request of open) {
      const closed = { organizationId, id: request.id, at };
      const resolved = await seatRequests.resolve({
        ...closed,
        status,
        resolvedByUserId: actingUserId,
      });
      if (resolved && status === "APPROVED") await seatRequests.settleSeat(closed);
    }
  }

  /** Lands the member grant an admission from waiting intends, then clears the intent. */
  private async finishAdmission({
    organizationId,
    userId,
    grantId,
    actingUserId,
    caller,
  }: {
    organizationId: string;
    userId: string;
    grantId: string;
    actingUserId: string | null;
    caller: AuthzGrantCaller;
  }): Promise<void> {
    const { admissions } = this.dependencies;
    await admissions.attachBindings({
      organizationId,
      bindings: [
        {
          bindingId: grantId,
          principal: { userId },
          role: "MEMBER",
          customRoleId: null,
          scopeType: "ORGANIZATION",
          scopeId: organizationId,
        },
      ],
      caller,
      actor: actingUserId
        ? { type: "user", id: actingUserId }
        : { type: "system", id: SYSTEM_ACTORS.organizationService },
      source: "grants-service",
      onDuplicate: "skip",
      requireProjection: true,
    });
    await admissions.completeAdmission({ organizationId, userId, grantId });
  }

  /** Finishes admissions whose grant failed after the enable; the same grant id keeps it safe. */
  private async resumeUnfinishedAdmissions(): Promise<SeatHoldCheckFailure[]> {
    const failures: SeatHoldCheckFailure[] = [];
    const unfinished = await this.repo
      .findUnfinishedSeatAdmissions({ limit: UNFINISHED_ADMISSIONS_PER_CHECK })
      .catch((error: unknown) => {
        logger.error({ error }, "reading unfinished admissions failed; the next check retries");
        return [];
      });
    for (const { organizationId, userId, grantId } of unfinished) {
      try {
        await this.finishAdmission({
          organizationId,
          userId,
          grantId,
          actingUserId: null,
          caller: { type: "system" },
        });
        await this.dependencies.grantCache.invalidateOrganization({ organizationId });
      } catch (error) {
        failures.push({
          organizationId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return failures;
  }

  /**
   * The hourly seat hold check: where holds ended, gives free full seats to the people waiting
   * longest, then deletes those holds; a failing organization keeps them for the next check. Last,
   * it finishes admissions whose grant failed after the enable.
   */
  async runSeatHoldCheck(): Promise<SeatHoldCheckOutcome> {
    const { seatHolds } = this.dependencies;
    const now = seatHolds.now();
    let admitted = 0;
    const failures: SeatHoldCheckFailure[] = [];
    for (const organizationId of await seatHolds.findOrganizationsWithEnded({ now })) {
      try {
        admitted += await this.dependencies.seats.withSeat({
          organizationId,
          work: (lease) => this.admitWaitingMembers({ organizationId, lease }),
        });
        await seatHolds.deleteEnded({ organizationId, now });
      } catch (error) {
        failures.push({
          organizationId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    failures.push(...(await this.resumeUnfinishedAdmissions()));
    return { admitted, failures };
  }

  /** Gives free full seats to the people waiting longest; answers how many were admitted. */
  private async admitWaitingMembers({
    organizationId,
    lease,
  }: {
    organizationId: string;
    lease: SeatLease;
  }): Promise<number> {
    let admitted = 0;
    for (const waiting of await this.dependencies.seatHolds.findWaitingMembers({
      organizationId,
    })) {
      const given = await this.admitWaitingMember({
        organizationId,
        userId: waiting.userId,
        actingUserId: null,
        caller: { type: "system" },
        lease,
      });
      if (!given) break;
      admitted += 1;
    }
    return admitted;
  }

  /** A role change onto a full seat takes one; one off a full seat leaves its hold. */
  private async transitionOnRoleChange({
    organizationId,
    userId,
    active,
    oldRole,
    oldPermissions,
    oldBillingOnly = false,
    role,
  }: {
    organizationId: string;
    userId: string;
    active: boolean;
    oldRole: OrganizationUserRole;
    oldPermissions: string[] | undefined;
    oldBillingOnly?: boolean;
    role: OrganizationUserRole;
  }): Promise<SeatTransition> {
    // A disabled membership holds no seat, so changing its role moves none.
    if (!active) return { kind: "unchanged" };
    const move = roleChangeSeatMove({ oldRole, oldPermissions, oldBillingOnly, role });
    const { seatHolds } = this.dependencies;
    if (move === "take") return seatHolds.takeOf({ organizationId, userId });
    if (move === "unchanged") return { kind: "unchanged" };
    return seatHolds.releaseOf({ organizationId, userId, reason: "DEMOTED" });
  }
}
