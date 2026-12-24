import type { AuthApi } from "@langwatch/auth-contract";
import { SYSTEM_ACTORS } from "@langwatch/authorization";
import { type AuthzApi, AuthzGrantNotConfirmedError } from "@langwatch/authz-contract";
import { HandledError } from "@langwatch/handled-error";
import {
  looksLikeSsoConnectionId,
  normalizeIdentifierValue,
  type SsoArrivalAdmission,
  type SsoArrivalPolicy,
  type SsoArrivingUser,
  ssoDomainStanding,
} from "@langwatch/identity-contract";
import { createLogger } from "@langwatch/observability";
import type { UserApi } from "@langwatch/user-contract";

import type { IdentityProofAdoptionService } from "../../../services/identity-proof-adoption.service.ts";
import type { SsoConnectionReadRepository } from "../../sso-connection/repositories/sso-connection.repository.ts";
import type {
  JoinedOrganization,
  SsoArrivalIdentityAdoption,
  SsoArrivalJoinFacts,
  SsoArrivalJoinRequests,
  SsoArrivalMemberships,
  SsoArrivalNotifications,
} from "../rules/sso-arrival-contract.rules.ts";
import { ARRIVAL_WAIT_MS, settlesInTime } from "./sso-arrival-wait.service.ts";
import { recordJoinFactInTime } from "./sso-join-fact.service.ts";

const logger = createLogger("langwatch:identity:sso-arrival");

/** Duplicate and ineligible join requests are ordinary arrival outcomes. */
const ROUTINE_REFUSALS = new Set(["join_request_already_pending", "join_not_available"]);

interface SsoArrivalServiceDeps {
  connections: SsoConnectionReadRepository;
  memberships: SsoArrivalMemberships;
  authz: AuthzApi;
  adoption: SsoArrivalIdentityAdoption;
  /** user's adoption: a connection on a domain its organization proved vouches for the address. */
  addresses: Pick<
    UserApi,
    "adoptByFederatedSignIn" | "countFederatedAdoptionDrops" | "markEmailConfirmed"
  >;
  /** identity's half of that adoption: the ways in it removed, retired from identity's tables. */
  waysIn: Pick<IdentityProofAdoptionService, "retireWaysIn" | "verifyProvedAddress">;
  /** auth's sessions, through identity's bound channel: ended around an adoption that drops. */
  sessions: Pick<AuthApi, "revokeAllBrowserSessions">;
  /** Where a landed join is recorded as identity's fact, for the sign-up card (ADR-228). */
  joins: SsoArrivalJoinFacts;
  /** Where a connection that ASKS raises its request. Absent, an arrival on
   *  such a connection admits nobody and says so, which is the safe
   *  direction for an unwired collaborator. */
  joinRequests?: SsoArrivalJoinRequests;
  /** Absent leaves an admission silent: it still happens, and the notice it
   *  owes is logged rather than sent. */
  notifications?: SsoArrivalNotifications;
}

type ArrivalProof = Pick<
  SsoArrivalAdmission,
  "user" | "account" | "assertedEmail" | "mintedSessionId"
> & { wait: ArrivalWait };

/** `over` once the sign-in stopped waiting and went on without this arrival. */
type ArrivalWait = { over: boolean };

/**
 * Applies a connection's arrival answer after authentication, then adopts an
 * admitted member. The account and session are already committed, so an
 * admission that fails is reported, never turned into a refused sign-in.
 */

export class SsoArrivalService {
  static create(deps: SsoArrivalServiceDeps): SsoArrivalService {
    return new SsoArrivalService(deps);
  }

  private constructor(private readonly deps: SsoArrivalServiceDeps) {}

  /**
   * Runs the arrival under one time limit. Past it the person is signed in and the arrival goes on
   * by itself; what it leaves unfinished, the next sign-in through the connection retries.
   */
  async admit(arrival: SsoArrivalAdmission): Promise<void> {
    const wait: ArrivalWait = { over: false };
    const work = this.runArrival({ ...arrival, wait });
    if (await settlesInTime({ work, waitMs: ARRIVAL_WAIT_MS })) return;
    wait.over = true;
    logger.error(
      { userId: arrival.user.id, connectionId: arrival.connectionId, domain: arrival.domain },
      "a single sign-on arrival did not finish in time; the sign-in went on without it",
    );
  }

  private async runArrival({
    user,
    connectionId,
    domain,
    account,
    assertedEmail,
    mintedSessionId,
    wait,
  }: SsoArrivalAdmission & { wait: ArrivalWait }): Promise<void> {
    try {
      const decision = await this.arrivalDecisionFor({ connectionId, domain });
      if (!decision) return;
      const { organizationId } = decision;
      const proof = { user, account, assertedEmail, mintedSessionId, wait };
      if (!(await this.confirmedOnLiveConnection({ ...proof, decision, connectionId }))) return;

      if (await this.deps.memberships.isMember({ organizationId, userId: user.id })) {
        // A retry resumes the grant the stored seat is worth: a Lite Member's is a Viewer.
        const roleOfSeat = async () => {
          const seat = await this.deps.memberships.getMemberSeat({
            organizationId,
            userId: user.id,
          });
          return seat === "EXTERNAL" ? ("VIEWER" as const) : ("MEMBER" as const);
        };
        await this.resumeAdmission({ user, organizationId, domain, role: roleOfSeat });
        await this.adoptIdentity(user.id);
        return;
      }
      if (decision.policy === "refuse") return;

      if (decision.policy === "request") {
        const joinRequests = this.deps.joinRequests;
        if (!joinRequests) {
          logger.error(
            { userId: user.id, connectionId, domain },
            "an arrival through a connection that raises join requests had nowhere to raise one, so nobody was admitted",
          );
          return;
        }
        await joinRequests.requestFromSsoArrival({ userId: user.id, organizationId, domain });
        return;
      }

      const organization = await this.deps.memberships.findOrganization({ organizationId });
      if (organization) {
        await this.joinOrganization({ user, org: organization, domain, connectionId });
        await this.adoptIdentity(user.id);
      }
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code === "string" && ROUTINE_REFUSALS.has(code)) {
        logger.info(
          { code, userId: user.id, connectionId, domain },
          "an arrival through a single sign-on connection was not queued",
        );
        return;
      }
      logger.error(
        { error, userId: user.id, connectionId, domain },
        "an arrival through a single sign-on connection was not admitted (the sign-in still succeeded)",
      );
    }
  }

  /** A pending invitation wins; otherwise a membership carrying a durable
   *  grant intent, which the admission is resumed from. */
  async joinOrganization({
    user,
    org,
    domain,
    connectionId,
  }: {
    user: SsoArrivingUser;
    org: JoinedOrganization;
    domain: string;
    connectionId: string;
  }): Promise<void> {
    const invite = await this.deps.memberships.applyPendingInvite({
      userId: user.id,
      organizationId: org.id,
      email: user.email,
    });
    if (invite.applied) {
      await this.announceAutoJoin({ user, org, inviteId: invite.inviteId });
      return;
    }

    const written = await this.deps.memberships.createMembership({
      organizationId: org.id,
      userId: user.id,
    });
    if (written.outcome === "created") {
      await this.recordArrival({ userId: user.id, organizationId: org.id, domain, connectionId });
    }
    if (written.seat === "DEVELOPER" || written.pending) {
      // A Developer seat gets no grant, so the row is the admission (ADR-171); a pending one
      // waits for a seat, shown to admins. Only the arrival that created it announces.
      if (written.outcome !== "created" || written.pending) return;
      await this.deps.notifications?.joinedAutomatically({
        organizationId: org.id,
        requesterUserId: user.id,
        domain,
      });
      await this.announceAutoJoin({ user, org, inviteId: null });
      return;
    }
    // A Lite seat is worth an organization-wide Viewer, as a SCIM create grants it.
    const role = written.seat === "EXTERNAL" ? "VIEWER" : "MEMBER";
    await this.resumeAdmission({ user, organizationId: org.id, domain, role: async () => role });
  }

  /** Says how they got here for member provenance; the membership stands either way. */
  private async recordArrival(args: {
    userId: string;
    organizationId: string;
    domain: string;
    connectionId: string;
  }): Promise<void> {
    try {
      await this.deps.joinRequests?.recordSsoArrival(args);
    } catch (error) {
      logger.warn(
        { error, userId: args.userId, connectionId: args.connectionId },
        "a single sign-on arrival was admitted but not recorded, so its member reads as unexplained",
      );
    }
  }

  /**
   * Finishes whatever the last attempt left behind, reusing the original
   * identity and timestamp so a retry re-emits the same fact. A retry can
   * never revive a grant somebody revoked.
   */
  private async resumeAdmission({
    user,
    organizationId,
    domain,
    role,
  }: {
    user: SsoArrivingUser;
    organizationId: string;
    domain: string;
    /** Asked only once an admission is found pending, since reading the seat costs a query. */
    role: () => Promise<"MEMBER" | "VIEWER">;
  }): Promise<void> {
    const scope = { organizationId, userId: user.id };
    let read = await this.deps.authz.readPendingAdmission(scope);
    if (!read.pending) return;

    if (read.admission.state === "pending") {
      await this.grantDefaultMembership({ ...scope, ...read.admission, role: await role() });
      read = await this.deps.authz.readPendingAdmission(scope);
      if (!read.pending) return;
      if (read.admission.state === "pending") throw new AuthzGrantNotConfirmedError();
    }
    if (read.admission.state === "revoked") {
      await this.deps.authz.clearPendingAdmission({ ...scope, grantId: read.admission.grantId });
      return;
    }

    const org = await this.deps.memberships.findOrganization({ organizationId });
    if (!org) return;
    // The notice is informational and the membership already landed, so an
    // unwired notifier is logged rather than allowed to hold the marker open
    // and re-run this admission on every later arrival.
    await this.deps.notifications?.joinedAutomatically({
      organizationId,
      requesterUserId: user.id,
      domain,
      admissionId: read.admission.grantId,
    });

    // The durable handoff stays AHEAD of clearing the marker: if this process
    // stops after it, the next arrival retries the same append and
    // completion; if the handoff fails, the marker is still the retry signal.
    const completed = await this.deps.authz.completeAdmission({
      ...scope,
      grantId: read.admission.grantId,
    });
    if (!completed) return;
    await this.announceAutoJoin({ user, org, inviteId: null });
  }

  /**
   * ADR-220 decision 6 (v14): the directory proves the address the provider asserted in THIS
   * sign-in, through a link the account still holds. Sessions end, adoption and retirement run,
   * sessions end again, identity verifies and user confirms. False admits nobody, unconfirmed.
   */
  private async confirmAddress({
    user,
    account,
    assertedEmail,
    mintedSessionId,
    wait,
  }: ArrivalProof): Promise<boolean> {
    if (!assertedEmail || !sameAddress(assertedEmail, user.email)) {
      logger.info(
        { userId: user.id },
        "a single sign-on arrival did not assert the address the account holds, so it confirms nothing",
      );
      return true;
    }
    const proof = {
      userId: user.id,
      email: user.email,
      vouchedBy: { provider: account.providerId, providerAccountId: account.accountId },
      vouchingLinkWritten: true,
    };
    const endEarlierSessions = async () => {
      // Once the wait is over the sign-in's own session exists, and unnamed it would end too.
      if (wait.over && !mintedSessionId) throw new Error("the sign-in stopped waiting");
      const earlier = { userId: user.id, exceptSessionId: mintedSessionId };
      await this.deps.sessions.revokeAllBrowserSessions(earlier);
    };
    try {
      if ((await this.deps.addresses.countFederatedAdoptionDrops(proof)) > 0) {
        await endEarlierSessions();
      }
      const adoption = await this.deps.addresses.adoptByFederatedSignIn(proof);
      if (adoption.outcome === "already_confirmed") return true;
      if (adoption.outcome !== "adopted") {
        logger.warn(
          { userId: user.id, outcome: adoption.outcome },
          "a single sign-on arrival's account no longer holds its address or its link, so it was not admitted",
        );
        return false;
      }
      const retirement = await this.deps.waysIn.retireWaysIn({
        userId: user.id,
        keep: {
          kind: "link",
          providerId: account.providerId,
          providerAccountId: account.accountId,
        },
        removedAccountIds: adoption.removedAccountIds,
      });
      // The SSO engine commits this sign-in's own session before the link hook runs, so it stays.
      await endEarlierSessions();
      if (!retirement.complete) {
        logger.warn(
          { userId: user.id },
          "identity left a way in it could not retire, so the arrival confirmed nothing and was not admitted; the next one retries",
        );
        return false;
      }
      await this.deps.waysIn.verifyProvedAddress({ userId: user.id, provedAddress: user.email });
      const confirmed = await this.deps.addresses.markEmailConfirmed({
        userId: user.id,
        email: user.email,
      });
      return confirmed !== "not_held";
    } catch (error) {
      logger.error(
        { error, userId: user.id },
        "an arrival on a proved domain could not adopt, retire, end sessions or confirm, so it was not admitted; the next one retries",
      );
      return false;
    }
  }

  /** Proved but not live: the link's adoption is finished, and nobody is admitted. */
  private async confirmedOnLiveConnection({
    decision,
    connectionId,
    ...proof
  }: ArrivalProof & {
    connectionId: string;
    decision: { organizationId: string; live: boolean };
  }): Promise<boolean> {
    if (!(await this.confirmAddress(proof))) return false;
    return decision.live || notLiveYet({ connectionId, organizationId: decision.organizationId });
  }

  private async adoptIdentity(userId: string): Promise<void> {
    await this.deps.adoption.adopt({ userId });
  }

  /**
   * Which answer this connection gives about somebody arriving on this
   * domain, or null when it gives none. Only domains it PROVED count, and not
   * one whose record lapsed: a lapse routes and provisions nobody (ADR-123).
   */
  private async arrivalDecisionFor({
    connectionId,
    domain,
  }: {
    connectionId: string;
    domain: string;
  }): Promise<{ policy: SsoArrivalPolicy; organizationId: string; live: boolean } | null> {
    // Most accounts through this seam are not connections at all: the expected
    // path, so it reads at debug rather than one line per ordinary sign-in.
    if (!looksLikeSsoConnectionId(connectionId)) {
      logger.debug(
        { reason: "not_a_connection_id", connectionId },
        "a single sign-on arrival was not considered for admission",
      );
      return null;
    }
    const connection = await this.deps.connections
      .getConnection({ connectionId })
      .catch((error: unknown) => {
        if (HandledError.isHandled(error) && error.code === "sso_connection_not_found") return null;
        throw error;
      });
    if (!connection) {
      logger.info(
        { reason: "connection_not_found", connectionId },
        "a single sign-on arrival was not considered for admission",
      );
      return null;
    }

    const standing = ssoDomainStanding({ connection, domain });
    // The resolver's proof vouches on a proved domain alone, so the arrival finishes its adoption.
    const refusal = this.standingRefusal(standing);
    if (refusal) {
      logger.info(
        { reason: refusal, connectionId, organizationId: connection.organizationId },
        "a single sign-on arrival was not considered for admission",
      );
      return null;
    }

    // Read off the connection rather than re-derived here: there is one field
    // and one answer, and this is the last reader that should keep a copy.
    return {
      policy: connection.arrivalPolicy,
      organizationId: connection.organizationId,
      live: standing.live,
    };
  }

  /** Why a domain's proof vouches for nobody; a connection not live yet is the caller's to read. */
  private standingRefusal({
    proved,
    lapsed,
  }: Pick<ReturnType<typeof ssoDomainStanding>, "proved" | "lapsed">):
    | "domain_not_proved"
    | "domain_proof_lapsed"
    | undefined {
    if (!proved) return "domain_not_proved";
    if (lapsed) return "domain_proof_lapsed";
    return undefined;
  }

  /** An admission retry re-emits the same fact, including its idempotency key. */
  private grantDefaultMembership({
    organizationId,
    userId,
    grantId,
    occurredAtMs,
    role,
  }: {
    organizationId: string;
    userId: string;
    grantId: string;
    occurredAtMs: number;
    role: "MEMBER" | "VIEWER";
  }): Promise<unknown> {
    return this.deps.authz.attachBindings({
      organizationId,
      bindings: [
        {
          bindingId: grantId,
          principal: { userId },
          role,
          customRoleId: null,
          scopeType: "ORGANIZATION",
          scopeId: organizationId,
        },
      ],
      // The signup is the product acting on a domain rule, not an
      // administrator granting access.
      caller: { type: "system" },
      actor: { type: "system", id: SYSTEM_ACTORS.ssoAutoJoin },
      onDuplicate: "skip",
      commandId: `sso-admission:${grantId}`,
      occurredAtMs,
      requireProjection: true,
    });
  }

  /** The success-side announcements once the membership landed, and the join's fact. */
  private async announceAutoJoin({
    user,
    org,
    inviteId,
  }: {
    user: SsoArrivingUser;
    org: JoinedOrganization;
    inviteId: string | null;
  }): Promise<void> {
    logger.info(
      { userId: user.id, organizationId: org.id, inviteId },
      inviteId
        ? "Applied pending invite on SSO signup"
        : "Auto-added new user to SSO organization (default MEMBER)",
    );

    this.deps.notifications?.startNurturing({
      userId: user.id,
      email: user.email,
      name: user.name,
      organizationId: org.id,
      organizationName: org.name,
    });

    await recordJoinFactInTime({ joins: this.deps.joins, userId: user.id, organizationId: org.id });
  }
}

/** One address in two spellings: case and surrounding space aside, as identity folds them. */
function sameAddress(left: string, right: string): boolean {
  return normalizeIdentifierValue(left) === normalizeIdentifierValue(right);
}

/** A connection not live yet admits nobody, though its proved domain finished the adoption. */
function notLiveYet(context: { connectionId: string; organizationId: string }): false {
  logger.info(
    { reason: "domain_not_live", ...context },
    "a single sign-on arrival was not considered for admission",
  );
  return false;
}
