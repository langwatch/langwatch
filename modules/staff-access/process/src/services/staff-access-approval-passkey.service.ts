import {
  type AuthApi,
  type PasskeyAssertionOptions,
  PasskeyAssertionRefusedError,
  type PasskeyAssertionResponse,
  type VerifiedPasskeyAssertion,
} from "@langwatch/auth-contract";
import { generate } from "@langwatch/ksuid";
import {
  type StaffAccessApprovalPasskeyView,
  StaffApprovalPasskeyNotMarkedError,
  StaffPasskeyTooNewError,
} from "@langwatch/staff-access-contract";
import { type Instant, Temporal } from "@langwatch/time";

import type {
  StaffAccessApprovalPasskeyRepository,
  StaffAccessApprovalPasskeyRow,
  StaffAccessChallengeRepository,
} from "../repositories/staff-access.repository.ts";
import {
  approvalPasskeyStanding,
  assertionChallengeOf,
  freshChallenge,
  isoText,
  later,
  STAFF_ACCESS_APPROVAL_PASSKEY_MIN_AGE_MS,
  STAFF_ACCESS_CHALLENGE_TTL_MS,
  STAFF_ACCESS_MARK_PASSKEY_PURPOSE,
} from "../rules/staff-access.rules.ts";
import type { StaffAccessNoticeService } from "./staff-access-notice.service.ts";

type ApprovalPasskeyDeps = Readonly<{
  approvalPasskeys: StaffAccessApprovalPasskeyRepository;
  challenges: StaffAccessChallengeRepository;
  auth: Pick<AuthApi, "assertRecentSignIn" | "passkeyAssertionOptions" | "verifyPasskeyAssertion">;
  notices: Pick<StaffAccessNoticeService, "tellOtherOperators">;
  now: () => Instant;
}>;

/**
 * The one passkey an operator marked for approvals (ADR-202, 2026-12-04). Marking needs a fresh
 * sign-in and a signature by that passkey; an approval is accepted only from it, once it is a
 * day old by its own registration time and older than the request.
 */
export class StaffAccessApprovalPasskeyService {
  private constructor(private readonly deps: ApprovalPasskeyDeps) {}

  static create(deps: ApprovalPasskeyDeps): StaffAccessApprovalPasskeyService {
    return new StaffAccessApprovalPasskeyService(deps);
  }

  async findView({ userId }: { userId: string }): Promise<StaffAccessApprovalPasskeyView | null> {
    const [row] = await this.deps.approvalPasskeys.findByUser({ userId });
    return row ? viewOf(row) : null;
  }

  /** @throws {ReauthenticationRequiredError} unless the session is a fresh sign-in */
  async markOptions({
    userId,
    sessionId,
  }: {
    userId: string;
    sessionId: string | null;
  }): Promise<PasskeyAssertionOptions> {
    await this.deps.auth.assertRecentSignIn({ userId, sessionId });
    const at = this.deps.now();
    const challenge = freshChallenge();
    await this.deps.challenges.create({
      id: generate("staffchallenge").toString(),
      userId,
      purpose: STAFF_ACCESS_MARK_PASSKEY_PURPOSE,
      challenge,
      expiresAt: later({ at, ms: STAFF_ACCESS_CHALLENGE_TTL_MS }),
      usedAt: null,
      createdAt: at,
    });
    return this.deps.auth.passkeyAssertionOptions({ userId, challenge });
  }

  /**
   * @throws {ReauthenticationRequiredError} unless the session is a fresh sign-in
   * @throws {PasskeyAssertionRefusedError} when no open challenge matches or the signature fails
   */
  async mark({
    userId,
    sessionId,
    assertion,
  }: {
    userId: string;
    sessionId: string | null;
    assertion: PasskeyAssertionResponse;
  }): Promise<StaffAccessApprovalPasskeyView> {
    await this.deps.auth.assertRecentSignIn({ userId, sessionId });
    const at = this.deps.now();
    const signed = assertionChallengeOf({ clientDataJSON: assertion.response.clientDataJSON });
    const open = await this.deps.challenges.findOpen({
      userId,
      purpose: STAFF_ACCESS_MARK_PASSKEY_PURPOSE,
      at,
    });
    const challenge = open.find((row) => row.challenge === signed);
    if (!challenge) throw new PasskeyAssertionRefusedError({ reason: "bad_signature" });
    const passkey = await this.deps.auth.verifyPasskeyAssertion({
      userId,
      challenge: challenge.challenge,
      response: assertion,
    });
    if (!(await this.deps.challenges.claim({ id: challenge.id, at: this.deps.now() }))) {
      throw new PasskeyAssertionRefusedError({ reason: "bad_signature" });
    }
    const row: StaffAccessApprovalPasskeyRow = {
      userId,
      credentialId: passkey.credentialId,
      passkeyName: passkey.name,
      passkeyCreatedAt: Temporal.Instant.from(passkey.createdAt),
      markedAt: at,
    };
    await this.deps.approvalPasskeys.put(row);
    await this.deps.notices.tellOtherOperators({
      actingUserId: userId,
      subject: "An operator marked a passkey for staff access approvals",
      lines: [
        { label: "Passkey", value: passkey.name ?? "Unnamed passkey" },
        { label: "Passkey added", value: isoText(row.passkeyCreatedAt) },
      ],
      idempotencyKey: `staff-access-passkey-marked:${userId}:${challenge.id}`,
    });
    return viewOf(row);
  }

  /**
   * The operator's marked passkey, when it may approve a request made at `requestCreatedAt`.
   * @throws {StaffApprovalPasskeyNotMarkedError} when they marked none
   * @throws {StaffPasskeyTooNewError} when it is under a day old or newer than the request
   */
  async getApprover({
    userId,
    requestCreatedAt,
  }: {
    userId: string;
    requestCreatedAt: Instant;
  }): Promise<StaffAccessApprovalPasskeyRow> {
    const [row] = await this.deps.approvalPasskeys.findByUser({ userId });
    if (!row) throw new StaffApprovalPasskeyNotMarkedError();
    this.assertOldEnough({ passkeyCreatedAt: row.passkeyCreatedAt, requestCreatedAt });
    return row;
  }

  /**
   * The passkey that signed must be the marked one, and its registration time as auth reads it
   * must pass the same age rule.
   */
  assertSignedByApprover({
    approver,
    signed,
    requestCreatedAt,
  }: {
    approver: StaffAccessApprovalPasskeyRow;
    signed: VerifiedPasskeyAssertion;
    requestCreatedAt: Instant;
  }): void {
    if (signed.credentialId !== approver.credentialId) {
      throw new StaffApprovalPasskeyNotMarkedError();
    }
    this.assertOldEnough({
      passkeyCreatedAt: Temporal.Instant.from(signed.createdAt),
      requestCreatedAt,
    });
  }

  private assertOldEnough({
    passkeyCreatedAt,
    requestCreatedAt,
  }: {
    passkeyCreatedAt: Instant;
    requestCreatedAt: Instant;
  }): void {
    const verdict = approvalPasskeyStanding({
      passkeyCreatedAt,
      requestCreatedAt,
      at: this.deps.now(),
    });
    if (verdict.standing !== "may_approve") {
      throw new StaffPasskeyTooNewError({
        reason: verdict.standing,
        usableFrom: isoText(verdict.usableFrom),
      });
    }
  }
}

function viewOf(row: StaffAccessApprovalPasskeyRow): StaffAccessApprovalPasskeyView {
  return {
    name: row.passkeyName,
    createdAt: isoText(row.passkeyCreatedAt),
    usableFrom: isoText(
      later({ at: row.passkeyCreatedAt, ms: STAFF_ACCESS_APPROVAL_PASSKEY_MIN_AGE_MS }),
    ),
    markedAt: isoText(row.markedAt),
  };
}
