/** Invitation ceremony: non-fatal paths preserve membership as durable outcome. */

import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import {
  SignedInAddressRequiredError,
  InviteAlreadyAcceptedError,
  InviteExpiredError,
  InviteNotFoundError,
  InviteNotReadyForAcceptanceError,
  InviteWrongAccountError,
  MemberSeatLimitReachedError,
  OrganizationNotFoundError,
  type OrganizationApiCreateInvitationsInput,
  type OrganizationApiInviteScope,
  type InviteLanding,
  type OrganizationCaller,
  type OrganizationHumanCheck,
  type OrganizationInvite,
  type OrganizationInviteAccepted,
  type OrganizationInviteCreated,
  type OrganizationInviteExtended,
  type OrganizationInviteResent,
  type OrganizationListedInvite,
  type OrganizationPendingInviteApplied,
  type OrganizationUserRole,
  type OrganizationOpenInviteRefs,
  type PendingInvitationsByEmail,
  type PendingInvitationsForCaller,
  type OrganizationApiSeatCheckoutInput,
  type OrganizationSeatCheckoutRedirect,
} from "@langwatch/organization-contract";
import { toDate } from "@langwatch/time";

import type { HumanCheckChannel } from "../../../channels/human-check.channel.ts";
import { grantCallerOf } from "../../../rules/grant-caller.rules.ts";
import { ORGANIZATION_TO_TEAM_ROLE_MAP } from "../../../rules/member-role-constraints.rules.ts";
import { readSeatRefusal } from "../../../rules/seat-limit-refusal.rules.ts";
import type { OrganizationDirectory } from "../../../services/organization-directory.service.ts";
import type {
  OrganizationGrantCeilingService,
  OrganizationIntendedGrant,
} from "../../../services/organization-grant-ceiling.service.ts";
import type { OrganizationLifecycleNoticeService } from "../../../services/organization-lifecycle-notice.service.ts";
import type { OrganizationSignals } from "../../../services/organization-signals.service.ts";
import type { InviteCreationThrottleService } from "./invite-creation-throttle.service.ts";
import type { OrganizationInvitations } from "./organization-invitations.service.ts";

/** What the ceremony needs beside the invitation service itself. */
interface OrganizationInvitationDoorDependencies {
  readonly invitations: OrganizationInvitations;
  /** Auth's Turnstile check, asked before a browser's invitation write (ADR-211 v5). */
  readonly humanCheck: Pick<HumanCheckChannel, "assertPassed">;
  /** The one proven-address rule the join door also reads. */
  readonly directory: Pick<OrganizationDirectory, "findProvenAddresses">;
  readonly signals: OrganizationSignals;
  /** Where an invitation batch and an acceptance are recorded as organization's events. */
  readonly lifecycle: Pick<OrganizationLifecycleNoticeService, "membersInvited" | "inviteAccepted">;
  /** Authz's escalation rule: nobody invites anyone to more than the inviter holds. */
  readonly ceiling: Pick<OrganizationGrantCeilingService, "assertWithinCaller">;
  /** The sender-scoped per-hour creation counter, spent before a batch is written. */
  readonly creationThrottle: Pick<InviteCreationThrottleService, "assertCreationAllowed">;
  /** Billing's seat checkout, answering the pending subscription invitations are held on. */
  readonly billing: Pick<BillingApi, "createSeatCheckout">;
  /** The organisation's oldest team, where a checkout's invitations land, as billing's did. */
  getOldestTeamId(input: Readonly<{ organizationId: string }>): Promise<string>;
  /** Provisions the accepting person's personal workspace for this tenant. */
  ensurePersonalWorkspace(
    input: Readonly<{
      organizationId: string;
      displayName?: string | null;
      displayEmail?: string | null;
    }>,
    by: OrganizationCaller,
  ): Promise<unknown>;
}

export class OrganizationInvitationDoorService {
  static create(
    dependencies: OrganizationInvitationDoorDependencies,
  ): OrganizationInvitationDoorService {
    return new OrganizationInvitationDoorService(dependencies);
  }

  private constructor(private readonly deps: OrganizationInvitationDoorDependencies) {}

  /** The invitations waiting on the addresses this person has proven. */
  async listPendingForCaller(
    input: Readonly<{ userId: string }>,
  ): Promise<PendingInvitationsForCaller> {
    return this.deps.invitations.findPendingForAddresses({
      addresses: await this.deps.directory.findProvenAddresses(input),
    });
  }

  /** Every pending invitation on one address, in any organization: the operator's lookup. */
  findPendingByEmail(input: Readonly<{ email: string }>): Promise<PendingInvitationsByEmail> {
    return this.deps.invitations.findPendingByEmail(input);
  }

  /** Every open invitation on one address, in any organization: the operator's lookup. */
  findOpenByEmail(input: Readonly<{ email: string }>): Promise<OrganizationOpenInviteRefs> {
    return this.deps.invitations.findOpenByEmail(input);
  }

  /**
   * Invites a batch in the validation mode the caller chose. `strict` refuses
   * the whole batch by name on an unassignable team or role; `lenient` drops
   * that assignment (or invitation) and creates the rest.
   */
  async create(
    { humanCheck, ...input }: OrganizationApiCreateInvitationsInput,
    by: OrganizationCaller,
  ): Promise<OrganizationInviteCreated[]> {
    // Asked of the browser's form before the throttle spends: a script cannot mass-invite.
    if (humanCheck) {
      await this.deps.humanCheck.assertPassed({ ...humanCheck, purpose: "invite_sending" });
    }
    // Spent first, one per invited address: a refused batch never writes, and
    // a flooding sender spends against the counter, not the seat census.
    await this.deps.creationThrottle.assertCreationAllowed({
      organizationId: input.organizationId,
      senderUserId: by.id,
      count: input.invites.length,
    });

    // Acceptance writes these grants as a consequence, so the inviter's ceiling is asked here.
    await this.deps.ceiling.assertWithinCaller({
      organizationId: input.organizationId,
      caller: grantCallerOf(by),
      grants: input.invites.flatMap((invite) => intendedGrants(input.organizationId, invite)),
    });

    const created = await this.#createOrRefuse({ input, by });
    const withUrls = created.invites.map((record) => ({
      ...record,
      invite: inviteOnWire(record.invite),
      inviteUrl: this.deps.invitations.acceptUrl(record.invite.inviteCode),
    }));

    if (withUrls.length === 0) return withUrls;

    this.deps.lifecycle.membersInvited({
      organizationId: input.organizationId,
      userId: by.id,
      inviteIds: created.invites.map((record) => record.invite.id),
      roles: created.invites.map((record) => record.invite.role),
      teamMemberCount: created.organization.members.length + created.invites.length,
      invitees: await this.#inviteesWithAccounts(created.invites),
    });

    return withUrls;
  }

  revoke(input: OrganizationApiInviteScope): Promise<void> {
    return this.deps.invitations.revoke(input);
  }

  /**
   * Throttled per INVITATION, and checked before the resend so a refused
   * attempt leaves the live code and the already-sent link alone.
   */
  async resend(input: OrganizationApiInviteScope): Promise<OrganizationInviteResent> {
    await this.deps.invitations.assertSendAllowed({ inviteId: input.inviteId });

    const { invite, emailNotSent } = await this.deps.invitations.resend(input);

    return {
      invite: inviteOnWire(invite),
      emailNotSent,
      inviteUrl: this.deps.invitations.acceptUrl(invite.inviteCode),
    };
  }

  async extend(input: OrganizationApiInviteScope): Promise<OrganizationInviteExtended> {
    const { invite } = await this.deps.invitations.extend(input);

    return { invite: inviteOnWire(invite) };
  }

  /**
   * Refuses an address that already belongs to a member, then asks the inviter's ceiling, and
   * writes nothing: a seat bought for an invitation is refused here before anything is charged.
   */
  async checkInvitesWithinCaller(
    input: Readonly<{
      organizationId: string;
      invites: readonly Readonly<{ email: string; role: OrganizationUserRole; teamIds: string }>[];
    }>,
    by: OrganizationCaller,
  ): Promise<void> {
    await this.deps.invitations.assertNotAlreadyMembers({
      organizationId: input.organizationId,
      emails: input.invites.map((invite) => invite.email),
    });
    await this.deps.ceiling.assertWithinCaller({
      organizationId: input.organizationId,
      caller: grantCallerOf(by),
      grants: input.invites.flatMap((invite) => intendedGrants(input.organizationId, invite)),
    });
  }

  /**
   * Round 50 (C2 A): the ceiling first, so a refused invitation opens no checkout; then
   * billing's checkout; then the invitations, held payment pending on the subscription it opened.
   */
  async checkoutSeats(
    input: OrganizationApiSeatCheckoutInput,
    by: OrganizationCaller,
  ): Promise<OrganizationSeatCheckoutRedirect> {
    const { organizationId } = input;
    const teamIds =
      input.invites.length > 0 ? await this.deps.getOldestTeamId({ organizationId }) : "";
    const invites = input.invites.map(({ email, role }) => ({ email, role, teamIds }));
    if (invites.length > 0) await this.checkInvitesWithinCaller({ organizationId, invites }, by);

    const { url, subscriptionId } = await this.deps.billing.createSeatCheckout({
      organizationId,
      baseUrl: input.baseUrl,
      membersToAdd: input.totalSeats,
      ...(input.currency === undefined ? {} : { currency: input.currency }),
      ...(input.billingInterval === undefined ? {} : { billingInterval: input.billingInterval }),
      ...(input.retentionDays === undefined ? {} : { retentionDays: input.retentionDays }),
      customerEmail: by.email ?? null,
    });
    if (invites.length > 0) {
      await this.deps.invitations.createPaymentPending({ organizationId, subscriptionId, invites });
    }
    return { url };
  }

  /** Payment is no barrier: the inviter's ceiling is asked here, as for any invitation. */
  async createPaymentPending(
    input: Readonly<{
      organizationId: string;
      subscriptionId: string;
      invites: readonly Readonly<{ email: string; role: OrganizationUserRole; teamIds: string }>[];
    }>,
    by: OrganizationCaller,
  ): Promise<void> {
    await this.checkInvitesWithinCaller(input, by);

    return this.deps.invitations.createPaymentPending(input);
  }

  cancelPaymentPending(
    input: Readonly<{ organizationId: string; subscriptionIds: readonly string[] }>,
  ): Promise<void> {
    return this.deps.invitations.cancelPaymentPending(input);
  }

  approvePaymentPending(
    input: Readonly<{ subscriptionId: string; organizationId: string }>,
  ): Promise<void> {
    return this.deps.invitations.approvePaymentPending(input);
  }

  async list(input: Readonly<{ organizationId: string }>): Promise<OrganizationListedInvite[]> {
    const invites = await this.deps.invitations.list(input);
    return invites.map((invite) => ({ ...invite, ...inviteOnWire(invite) }));
  }

  /**
   * Applies the PENDING invitation an arriving address already holds, for a
   * caller that never saw an invitation code: the address IS the match.
   */
  applyPending(
    input: Readonly<{ userId: string; organizationId: string; email: string }>,
  ): Promise<OrganizationPendingInviteApplied> {
    return this.deps.invitations.applyPending(input);
  }

  /**
   * What the link may say to whoever holds it. Revoked reads like missing, so a guessed
   * code learns nothing; expired is its own refusal, recoverable by asking for a fresh one.
   */
  async landing(input: Readonly<{ inviteCode: string }>): Promise<InviteLanding> {
    const invite = await this.deps.invitations.findLandingByCode(input);

    if (!invite || invite.status === "REVOKED") throw new InviteNotFoundError();
    const status = this.deps.invitations.displayStatus(invite);
    if (status === "EXPIRED") throw new InviteExpiredError();

    return {
      organizationName: invite.organization.name,
      inviterName: invite.inviterName,
      alreadyAccepted: status === "ACCEPTED",
    };
  }

  requestFresh(input: Readonly<{ inviteCode: string }>): Promise<void> {
    return this.deps.invitations.requestFresh(input);
  }

  /**
   * Spends one invitation link. A revoked invitation reads exactly like a
   * missing one, revealing nothing about the organization or inviter.
   * Expired is different: the inviter resends in one click, its own refusal.
   */
  async accept(
    { humanCheck, ...input }: Readonly<{ inviteCode: string; humanCheck: OrganizationHumanCheck }>,
    by: OrganizationCaller,
  ): Promise<OrganizationInviteAccepted> {
    // Before the lookup, so an unchecked caller learns nothing about the code.
    await this.deps.humanCheck.assertPassed({ ...humanCheck, purpose: "invite_acceptance" });
    const invite = await this.deps.invitations.findByCode(input);

    if (!invite || invite.status === "REVOKED") throw new InviteNotFoundError();
    // An invitation targets an address, so a session carrying none cannot be
    // matched to one at all.
    if (!by.email) throw new SignedInAddressRequiredError();
    // A spent invitation writes nothing again: its grants may since have been changed (ADR-205).
    if (invite.status === "ACCEPTED") throw new InviteAlreadyAcceptedError();
    if (this.deps.invitations.displayStatus(invite) === "EXPIRED") throw new InviteExpiredError();
    if (invite.status !== "PENDING") throw new InviteNotReadyForAcceptanceError();

    // An invitation targets an ADDRESS, and any of this person's verified
    // identifiers holding it vouches for them. Somebody not yet on identifiers
    // falls back to a plain session-address comparison.
    const { matches, viaIdentifierId } = await this.deps.invitations.matchToAcceptor({
      inviteEmail: invite.email,
      sessionEmail: by.email,
      userId: by.id,
    });
    // Signed in as somebody else is a wrong turn, not a refusal: the screen
    // names which account is wanted and offers the way back. Masked, because
    // an invite code is a bearer token and a mismatch is not a hole to read
    // the invited address through.
    if (!matches) {
      throw new InviteWrongAccountError(this.deps.invitations.maskAddress(invite.email));
    }

    // No transaction: the invitation's grants are ledger commands, so the
    // membership row has to be committed before they are emitted, and the
    // invitation is marked ACCEPTED only once everything before it has landed.
    await this.deps.invitations.apply({ userId: by.id, invite, viaIdentifierId });

    // Billing only reaches no team or project, its own workspace included (ADR-205).
    if (!invite.billingOnly) {
      await this.#provisionPersonalWorkspace({ organizationId: invite.organizationId, by });
    }

    void this.deps.signals
      .announceJoin({
        userId: by.id,
        userName: by.name,
        userEmail: by.email,
        organizationId: invite.organization.id,
        organizationName: invite.organization.name,
      })
      .catch((failure: unknown) => this.deps.signals.reportError(failure));

    // Identity withdraws the same person's open join request from this fact (§9, R7).
    this.deps.lifecycle.inviteAccepted({
      organizationId: invite.organization.id,
      userId: by.id,
      inviteId: invite.id,
      organizationName: invite.organization.name,
      role: invite.role,
    });

    const projectSlug = await this.deps.invitations.findLandingProjectSlug({ invite });

    return {
      success: true,
      invite: { organization: { id: invite.organization.id, name: invite.organization.name } },
      project: projectSlug ? { slug: projectSlug } : null,
      ...(invite.billingOnly ? { billingOnly: true } : {}),
    };
  }

  async #createOrRefuse({
    input,
    by,
  }: {
    input: OrganizationApiCreateInvitationsInput;
    by: OrganizationCaller;
  }) {
    try {
      return await this.deps.invitations.create({
        ...input,
        requestedBy: by.id,
        user: { id: by.id, name: by.name, email: by.email },
      });
    } catch (error) {
      if (error instanceof OrganizationNotFoundError) throw error;

      const refusal = readSeatRefusal(error);
      if (refusal.kind === "other") throw error;
      const { limit } = refusal;

      // Told, not just refused: an organization that has run out of seats is
      // something its administrators act on, and the refusal itself only
      // reaches whoever was inviting.
      void this.deps.invitations
        .notifySeatLimitReached({ organizationId: input.organizationId, ...limit })
        .catch((failure: unknown) => this.deps.signals.reportError(failure));

      throw new MemberSeatLimitReachedError({ meta: limit });
    }
  }

  /**
   * The invitees who already hold an account, named on the batch's fact so identity answers
   * their open join requests from its own side (R7). Spec: specs/identity/join-requests.feature
   */
  async #inviteesWithAccounts(
    invites: readonly Readonly<{ invite: { id: string; email: string } }>[],
  ): Promise<{ inviteId: string; userId: string }[]> {
    const invitees = await Promise.all(
      invites.map(async ({ invite }) => {
        const userId = await this.deps.invitations
          .findUserIdByEmail({ email: invite.email })
          .catch((failure: unknown) => {
            this.deps.signals.reportError(failure);
            return null;
          });
        return userId ? { inviteId: invite.id, userId } : null;
      }),
    );
    return invitees.filter((invitee) => invitee !== null);
  }

  /**
   * Idempotent, and outside the acceptance: an unexpected failure here must
   * not roll the membership back — the next session's lazy backfill recovers
   * it. Reported so a systemic regression is visible before workspaces go missing.
   */
  async #provisionPersonalWorkspace(input: {
    organizationId: string;
    by: OrganizationCaller;
  }): Promise<void> {
    try {
      await this.deps.ensurePersonalWorkspace(
        {
          organizationId: input.organizationId,
          displayName: input.by.name,
          displayEmail: input.by.email,
        },
        input.by,
      );
    } catch (error) {
      this.deps.signals.reportError(error, {
        extra: {
          origin: "organization.acceptInvite",
          userId: input.by.id,
          organizationId: input.organizationId,
        },
      });
    }
  }
}

function inviteOnWire(invite: OrganizationInvite): OrganizationInviteCreated["invite"] {
  return {
    ...invite,
    expiration: invite.expiration === null ? null : toDate(invite.expiration),
    createdAt: toDate(invite.createdAt),
    updatedAt: toDate(invite.updatedAt),
  };
}

/** The grants accepting this invitation would write: its organization role and each team role. */
function intendedGrants(
  organizationId: string,
  invite: Readonly<{
    role: OrganizationUserRole;
    teamIds?: string;
    teams?: OrganizationApiCreateInvitationsInput["invites"][number]["teams"];
    billingOnly?: boolean;
  }>,
): OrganizationIntendedGrant[] {
  const organizationGrant: OrganizationIntendedGrant = {
    role: ORGANIZATION_TO_TEAM_ROLE_MAP[invite.role],
    scopeType: "ORGANIZATION",
    scopeId: organizationId,
  };
  // Billing only writes the Billing grant at the organization and nothing else (ADR-205).
  if (invite.billingOnly) return [{ ...organizationGrant, billing: true }];
  // As invite-team-assignment.service.ts resolves: explicit teams, else legacy ids at the
  // default team role.
  if (!invite.teams || invite.teams.length === 0) {
    const legacyTeamIds = (invite.teamIds ?? "")
      .split(",")
      .map((teamId) => teamId.trim())
      .filter(Boolean);
    return [
      organizationGrant,
      ...legacyTeamIds.map((teamId): OrganizationIntendedGrant => ({
        role: ORGANIZATION_TO_TEAM_ROLE_MAP[invite.role],
        scopeType: "TEAM",
        scopeId: teamId,
      })),
    ];
  }
  const teamGrants = invite.teams.map((team): OrganizationIntendedGrant => {
    if (team.role === "ADMIN" || team.role === "MEMBER" || team.role === "VIEWER") {
      return { role: team.role, scopeType: "TEAM", scopeId: team.teamId };
    }
    return {
      role: "CUSTOM",
      customRoleId: team.customRoleId ?? null,
      scopeType: "TEAM",
      scopeId: team.teamId,
    };
  });
  return [organizationGrant, ...teamGrants];
}
