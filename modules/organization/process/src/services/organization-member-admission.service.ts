import { SYSTEM_ACTORS, type LedgerActor } from "@langwatch/authorization";
import { newAuthzGrantId, type AuthzApi } from "@langwatch/authz-contract";
import { HandledError } from "@langwatch/handled-error";
import { createLogger } from "@langwatch/observability";
import {
  admissionSeat,
  type AdmissionSeat,
  CannotRemoveLastAdminError,
  CannotRemoveSelfError,
  DEFAULT_DIRECTORY_SEAT,
  OrganizationUserRole,
  type OrganizationAdmission,
} from "@langwatch/organization-contract";

import type { OrganizationMembershipRepository } from "../repositories/organization-membership.repository.ts";
import type { DeveloperAdmissionVia } from "../rules/admission-audit.rules.ts";
import type { OrganizationSeatLicense } from "./organization-seat-license.service.ts";
import type { SeatHoldService } from "./seat-hold.service.ts";

const logger = createLogger("langwatch:organization:member-admission");

/** The grant half of an admission, answered by the authorization peer. */
export type OrganizationAdmissions = Pick<AuthzApi, "attachBindings" | "completeAdmission">;

/** Records a removed member's archived personal teams; project archives their projects (§9). */
export interface PersonalWorkspaceArchiveNotice {
  personalWorkspaceArchived(input: {
    organizationId: string;
    userId: string;
    teamIds: string[];
  }): Promise<void>;
}

/** Records a membership change as organization's fact; peers such as governance react (§9). */
export interface OrganizationMemberChangeNotice {
  memberRemoved(input: {
    organizationId: string;
    userId: string;
    removedByUserId: string | null;
    heldFullSeat?: boolean;
  }): Promise<void>;
  memberDepartmentChanged(input: {
    organizationId: string;
    userId: string;
    departmentId: string | null;
  }): Promise<void>;
}

/** Admitting a member on the joiner seat, and removing one without orphaning the organization. */
export class OrganizationMemberAdmissionService {
  static create(dependencies: {
    repository: OrganizationMembershipRepository;
    admissions: OrganizationAdmissions;
    /** The licence's seats, asked before a full seat (seat-limit-at-provisioning.feature). */
    seats: Pick<OrganizationSeatLicense, "checkLimit" | "holdsFullSeat" | "withSeat">;
    workspaceNotices: PersonalWorkspaceArchiveNotice;
    memberNotices: OrganizationMemberChangeNotice;
    seatHolds: SeatHoldService;
  }): OrganizationMemberAdmissionService {
    return new OrganizationMemberAdmissionService(dependencies);
  }

  private constructor(
    private readonly dependencies: {
      repository: OrganizationMembershipRepository;
      admissions: OrganizationAdmissions;
      /** The licence's seats, asked before a full seat (seat-limit-at-provisioning.feature). */
      seats: Pick<OrganizationSeatLicense, "checkLimit" | "holdsFullSeat" | "withSeat">;
      workspaceNotices: PersonalWorkspaceArchiveNotice;
      memberNotices: OrganizationMemberChangeNotice;
      /** The 30-day seat hold a removal leaves and a return takes back (seat-rotation.feature). */
      seatHolds: SeatHoldService;
    },
  ) {}

  private get repo(): OrganizationMembershipRepository {
    return this.dependencies.repository;
  }

  /**
   * Removes a user from an organization and all its teams.
   */
  async deleteMember(params: {
    organizationId: string;
    userId: string;
    actingUserId?: string | null;
  }): Promise<void> {
    if (params.actingUserId != null && params.actingUserId === params.userId) {
      throw new CannotRemoveSelfError();
    }

    await this.repo.getMembership({
      organizationId: params.organizationId,
      userId: params.userId,
    });
    const heldFullSeat = await this.dependencies.seats.holdsFullSeat({
      organizationId: params.organizationId,
      userId: params.userId,
    });

    const release = await this.dependencies.seatHolds.releaseOf({
      organizationId: params.organizationId,
      userId: params.userId,
      reason: "REMOVED",
    });
    const teamIds = await this.repo.deleteMember({
      organizationId: params.organizationId,
      userId: params.userId,
      actingUserId: params.actingUserId ?? null,
      seatHold: release?.kind === "released" ? release.hold : null,
    });
    await this.dependencies.memberNotices.memberRemoved({
      organizationId: params.organizationId,
      userId: params.userId,
      removedByUserId: params.actingUserId ?? null,
      heldFullSeat,
    });
    if (teamIds.length === 0) return;
    await this.dependencies.workspaceNotices.personalWorkspaceArchived({
      organizationId: params.organizationId,
      userId: params.userId,
      teamIds,
    });
  }

  /** Admits somebody on the seat the licence leaves free (ADR-171, admission-seat.ts). A MEMBER
   *  or Lite row carries the grant intent an unfinished admission resumes from, in the ledger's
   *  own scheme (ADR-129); a DEVELOPER or pending row is the whole admission, no grant. */
  async createMembership({
    organizationId,
    userId,
    admittedBy,
    seat,
    origin,
  }: {
    organizationId: string;
    userId: string;
    admittedBy?: Readonly<{ actor: LedgerActor; commandId: string }>;
    seat?: "MEMBER" | "DEVELOPER";
    origin?: "web" | "cli";
  }): Promise<OrganizationAdmission> {
    const grantId = newAuthzGrantId();
    const requested = seat ?? (await this.repo.readJoinerSeat({ organizationId }));
    const admission = await this.dependencies.seats.withSeat({
      organizationId,
      work: async (lease) => {
        // A person back within their hold takes the held seat, not a second one.
        const [hold] =
          requested === "MEMBER"
            ? await this.dependencies.seatHolds.findLiveHolds({ organizationId, userId })
            : [];
        const decided = hold
          ? admissionSeat({ requested, fullSeatFree: true, liteSeatFree: true })
          : await this.decideSeat({
              organizationId,
              userId,
              requested,
              directoryArrival: admittedBy === undefined,
            });
        await lease.assertHeld();
        return this.repo.createMembership({
          organizationId,
          userId,
          pendingAdmissionId: grantId,
          via: admissionVia(admittedBy),
          seat: decided.role,
          pending: decided.pending,
          ...(decided.waitsForLite ? { waitsForLite: true } : {}),
          ...(origin === undefined ? {} : { origin }),
          ...(hold ? { seatTakenAt: hold.seatTakenAt } : {}),
          actorUserId: admittedBy?.actor.type === "user" ? admittedBy.actor.id : null,
        });
      },
    });
    if (
      admission.outcome !== "created" ||
      !admittedBy ||
      admission.pending ||
      admission.seat === "DEVELOPER"
    ) {
      return admission;
    }

    // A join lands its grant here, audited to whoever admitted it: `join-request`
    // is deliberately auditable, so an automatic join reads like a clicked one.
    await this.dependencies.admissions.attachBindings({
      organizationId,
      bindings: [
        {
          bindingId: grantId,
          principal: { userId },
          // A Lite seat is worth an organization-wide Viewer, as a SCIM create grants it.
          role: admission.seat === "EXTERNAL" ? "VIEWER" : "MEMBER",
          customRoleId: null,
          scopeType: "ORGANIZATION",
          scopeId: organizationId,
        },
      ],
      caller: { type: "system" },
      actor: admittedBy.actor,
      source: "join-request",
      onDuplicate: "skip",
      commandId: admittedBy.commandId,
      requireProjection: true,
    });
    await this.dependencies.admissions.completeAdmission({ organizationId, userId, grantId });
    return admission;
  }

  /**
   * Enables a person held for a Lite Member seat with the organization-wide Viewer grant an
   * arrival admitted at once holds. Answers false, writing nothing, when they are not held for
   * one. The caller holds the seat lease; a grant that fails resumes at their next sign-in.
   */
  async admitHeldForLite({
    organizationId,
    userId,
    actingUserId,
  }: {
    organizationId: string;
    userId: string;
    actingUserId: string | null;
  }): Promise<boolean> {
    const [standing] = await this.repo.findSeatStandings({ organizationId, userId });
    if (!standing || standing.disabledAt === null || standing.seatPendingLite !== true) {
      return false;
    }
    const grantId = newAuthzGrantId();
    const admitted = await this.repo.admitWaitingMember({
      organizationId,
      userId,
      pendingAdmissionId: grantId,
      seat: { kind: "unchanged" },
      actorUserId: actingUserId,
      heldFor: "lite",
    });
    if (!admitted) return false;
    const { admissions } = this.dependencies;
    try {
      await admissions.attachBindings({
        organizationId,
        bindings: [
          {
            bindingId: grantId,
            principal: { userId },
            role: "VIEWER",
            customRoleId: null,
            scopeType: "ORGANIZATION",
            scopeId: organizationId,
          },
        ],
        caller: { type: "system" },
        actor: actingUserId
          ? { type: "user", id: actingUserId }
          : { type: "system", id: SYSTEM_ACTORS.organizationService },
        source: "grants-service",
        onDuplicate: "skip",
        requireProjection: true,
      });
      await admissions.completeAdmission({ organizationId, userId, grantId });
    } catch (error) {
      logger.error(
        { error, organizationId, userId },
        "enabled Lite Member's grant failed; their next sign-in resumes it",
      );
    }
    return true;
  }

  /** Asks the seats only for a full seat: a Developer is its own seat (ADR-171). The person
   *  admitted stands in as the plan user; no human acts on an arrival. A first single sign-on
   *  follows the organization's seat for new directory members. */
  private async decideSeat({
    organizationId,
    userId,
    requested,
    directoryArrival,
  }: {
    organizationId: string;
    userId: string;
    requested: "MEMBER" | "DEVELOPER";
    directoryArrival: boolean;
  }): Promise<AdmissionSeat<"MEMBER" | "DEVELOPER">> {
    if (requested === "DEVELOPER") {
      return admissionSeat({ requested, fullSeatFree: true, liteSeatFree: true });
    }
    const user = { id: userId };
    const [members, membersLite, directorySeat] = await Promise.all([
      this.dependencies.seats.checkLimit({ organizationId, resource: "members", user }),
      this.dependencies.seats.checkLimit({ organizationId, resource: "membersLite", user }),
      directoryArrival
        ? this.repo.readDirectorySeat({ organizationId })
        : Promise.resolve(DEFAULT_DIRECTORY_SEAT),
    ]);
    return admissionSeat({
      requested,
      fullSeatFree: members.allowed,
      liteSeatFree: membersLite.allowed,
      directorySeat,
    });
  }

  /** Refuses when taking this member out would leave the organization with no
   *  administrator who can sign in — the one lockout nothing inside the product
   *  can undo. Asked by callers whose own path writes the membership row. */
  async assertRemovalKeepsAnAdministrator(params: {
    organizationId: string;
    userId: string;
  }): Promise<void> {
    const membership = await this.repo.getMembership(params).catch((error: unknown) => {
      if (HandledError.isHandled(error) && error.code === "member_not_found") return undefined;
      throw error;
    });
    // Not a member, or not an administrator who can sign in: there is no
    // administrator to lose, so there is nothing to refuse.
    if (!membership) return;
    if (membership.role !== OrganizationUserRole.ADMIN || membership.disabledAt !== null) return;

    const administrators = await this.repo.findActiveAdministratorIds({
      organizationId: params.organizationId,
    });
    if (administrators.some((administrator) => administrator !== params.userId)) return;

    throw new CannotRemoveLastAdminError();
  }
}

/** The route an admission arrived by, as its audit row names it. */
function admissionVia(
  admittedBy: Readonly<{ actor: LedgerActor; commandId: string }> | undefined,
): DeveloperAdmissionVia {
  if (!admittedBy) return "sso";
  return admittedBy.actor.type === "user" ? "join-request-approved" : "domain-join";
}
