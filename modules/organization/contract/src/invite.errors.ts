/**
 * The invite domain's named failures. In the contract because both transports and the client
 * presentation registry read them: the server throws, the tRPC router maps, and the REST
 * surface answers the code directly.
 */
import { HandledError, remediation } from "@langwatch/handled-error";

/**
 * Message thrown by `invite.acceptInvite` when the invite has already
 * been consumed. Shared between server (where it's thrown) and client (where
 * it's matched to trigger a redirect) so the two cannot drift.
 */
export const INVITE_ALREADY_ACCEPTED_MESSAGE = "Invite was already accepted" as const;

export const INVITE_NOT_READY_MESSAGE = "Invite is not ready to be accepted" as const;

/**
 * An invite for this email is already pending in the organization. Handled (409): the tRPC
 * router keeps its own instanceof mapping, and the REST surface answers the code directly, so a
 * provisioning tool can treat the conflict as already-done.
 */
export class DuplicateInviteError extends HandledError {
  declare readonly code: "duplicate_invite";

  constructor(email: string) {
    super("duplicate_invite", `An active invitation for ${email} already exists`, {
      httpStatus: 409,
      meta: { email },
      ...remediation("duplicate_invite"),
    });
    this.name = "DuplicateInviteError";
  }
}

/**
 * A plus address (name+tag@domain) whose domain does not allow plus-addressed sign-ups (ADR-221).
 * The invitation would create an account the sign-up rule refuses, so it is refused when sent.
 */
export class InvitePlusAddressRefusedError extends HandledError {
  declare readonly code: "invite_plus_address_refused";

  constructor({ email, domain }: { email: string; domain: string }) {
    super("invite_plus_address_refused", `${email} can't be invited`, {
      httpStatus: 422,
      fault: "customer",
      meta: { email, domain },
      ...remediation("invite_plus_address_refused"),
    });
    this.name = "InvitePlusAddressRefusedError";
  }
}

/**
 * The address being invited already belongs to a member of this organization. Handled rather
 * than silently allowed: inviting someone who is already here used to succeed, writing a
 * pending invite row beside the membership it duplicated.
 */
export class AlreadyOrganizationMemberError extends HandledError {
  declare readonly code: "already_organization_member";

  constructor(email: string) {
    super("already_organization_member", "This person is already a member of the organization", {
      meta: { email },
      httpStatus: 409,
      fault: "customer",
    });
    this.name = "AlreadyOrganizationMemberError";
  }
}

/** Already accepted invites redirect to the organization, not an error page. */
export class InviteAlreadyAcceptedError extends HandledError {
  declare readonly code: "invite_already_accepted";

  constructor() {
    super("invite_already_accepted", INVITE_ALREADY_ACCEPTED_MESSAGE, {
      httpStatus: 400,
      fault: "customer",
    });
    this.name = "InviteAlreadyAcceptedError";
  }
}

/**
 * The invitation exists and is neither spent nor expired, but is waiting on
 * something else - an approval, or a payment - so it cannot be spent yet.
 */
export class InviteNotReadyForAcceptanceError extends HandledError {
  declare readonly code: "invite_not_ready";

  constructor() {
    super("invite_not_ready", INVITE_NOT_READY_MESSAGE, {
      httpStatus: 400,
      fault: "customer",
    });
    this.name = "InviteNotReadyForAcceptanceError";
  }
}

export class InviteExpiredError extends HandledError {
  declare readonly code: "invite_expired";

  constructor() {
    super("invite_expired", "This invitation has expired", {
      httpStatus: 410,
    });
    this.name = "InviteExpiredError";
  }
}

export class InviteNotFoundError extends HandledError {
  declare readonly code: "invite_not_found";

  constructor(message = "Invitation not found or is not waiting for approval") {
    super("invite_not_found", message, { httpStatus: 404 });
    this.name = "InviteNotFoundError";
  }
}

/**
 * An invite's team assignment named a team outside the organization. Refused loudly on the API
 * surface: silently dropping the assignment (the lenient mode the invite form uses) would let a
 * provisioning tool believe the team membership was granted.
 */
export class TeamNotInOrganizationError extends HandledError {
  declare readonly code: "team_not_in_organization";

  constructor(teamId: string) {
    super("team_not_in_organization", "That team does not belong to this organization", {
      httpStatus: 422,
      meta: { teamId },
    });
    this.name = "TeamNotInOrganizationError";
  }
}

/**
 * Somebody is signed in, and the account they are signed in as is not the one the invitation
 * names. Not a refusal: the way out is to sign in as the invited account, and the screen offers
 * exactly that.
 */
export class InviteWrongAccountError extends HandledError {
  declare readonly code: "invite_wrong_account";

  constructor(invitedHint: string) {
    super("invite_wrong_account", "This invitation was sent to a different account", {
      httpStatus: 403,
      meta: { invitedHint },
    });
    this.name = "InviteWrongAccountError";
  }
}

/**
 * A resend or a fresh-invitation request came too soon after the last one. Both sides of the
 * invitation can trigger an email — the admin resending and the invitee asking again — so both
 * are throttled, and both land here.
 */
export class InviteThrottledError extends HandledError {
  declare readonly code: "invite_throttled";

  constructor(retryAfterSeconds: number) {
    super(
      "invite_throttled",
      "That invitation was just sent. Give it a moment before sending another",
      { httpStatus: 429, meta: { retryAfterSeconds } },
    );
    this.name = "InviteThrottledError";
  }
}

/**
 * One sender created more invitations in an hour than their plan carries.
 * Sender-scoped, not organization-scoped: an admin hopping projects must not
 * reset the counter. `fault: "customer"` — the batch is theirs, and so is the wait.
 */
export class InvitesRateLimitedError extends HandledError {
  declare readonly code: "invites_rate_limited";

  constructor(retryAfterSeconds: number) {
    super("invites_rate_limited", "Too many invitations created in the last hour", {
      httpStatus: 429,
      retryable: true,
      fault: "customer",
      meta: { retryAfterSeconds },
    });
    this.name = "InvitesRateLimitedError";
  }
}

export class InviteNotReadyError extends Error {
  constructor(inviteId: string, status: string) {
    super(`Cannot apply invite ${inviteId}: status is ${status}, expected PENDING`);
    this.name = "InviteNotReadyError";
  }
}
