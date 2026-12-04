import {
  type AuthApi,
  type PasskeyAssertionOptions,
  PasskeyAssertionRefusedError,
  type PasskeyAssertionResponse,
  type VerifiedPasskeyAssertion,
} from "@langwatch/auth-contract";
import { generate } from "@langwatch/ksuid";
import type { Instant } from "@langwatch/time";

import type {
  StaffAccessApprovalPasskeyRepository,
  StaffAccessChallengeRepository,
} from "../repositories/staff-access.repository.ts";
import {
  approvalChallengeOf,
  approvalPurposeOf,
  assertionChallengeOf,
  freshChallenge,
  later,
  STAFF_ACCESS_CHALLENGE_TTL_MS,
  type StaffAccessApprovalFields,
} from "../rules/staff-access.rules.ts";
import { StaffAccessApprovalPasskeyService } from "./staff-access-approval-passkey.service.ts";
import type { StaffAccessNoticeService } from "./staff-access-notice.service.ts";

type CeremonyDeps = Readonly<{
  challenges: StaffAccessChallengeRepository;
  approvalPasskeys: StaffAccessApprovalPasskeyRepository;
  auth: Pick<AuthApi, "assertRecentSignIn" | "passkeyAssertionOptions" | "verifyPasskeyAssertion">;
  notices: Pick<StaffAccessNoticeService, "tellOtherOperators">;
  now: () => Instant;
}>;

/** The request an approval ceremony is for, and the fields it hashes with a given nonce. */
type CeremonySubject = Readonly<{
  userId: string;
  request: Readonly<{ id: string; createdAt: Instant }>;
  fieldsOf: (nonce: string) => StaffAccessApprovalFields;
}>;

/** What a spent ceremony proves: the signing passkey, the hash it signed and the nonce in it. */
export type SpentApprovalCeremony = Readonly<{
  signed: VerifiedPasskeyAssertion;
  signedHash: string;
  nonce: string;
}>;

/**
 * One approval ceremony (ADR-202, 2026-12-04): a stored single-use nonce hashed with the shown
 * fields, offered to and verified against the operator's marked approval passkey only.
 */
export class StaffAccessApprovalCeremonyService {
  private readonly approvers: StaffAccessApprovalPasskeyService;

  private constructor(private readonly deps: CeremonyDeps) {
    this.approvers = StaffAccessApprovalPasskeyService.create(deps);
  }

  static create(deps: CeremonyDeps): StaffAccessApprovalCeremonyService {
    return new StaffAccessApprovalCeremonyService(deps);
  }

  /**
   * @throws {StaffApprovalPasskeyNotMarkedError} when the operator marked no approval passkey
   * @throws {StaffPasskeyTooNewError} when it is under a day old or newer than the request
   */
  async open(subject: CeremonySubject): Promise<PasskeyAssertionOptions> {
    const { userId, request, fieldsOf } = subject;
    const requestCreatedAt = request.createdAt;
    const approver = await this.approvers.getApprover({ userId, requestCreatedAt });
    const at = this.deps.now();
    const nonce = freshChallenge();
    await this.deps.challenges.create({
      id: generate("staffchallenge").toString(),
      userId,
      purpose: approvalPurposeOf(request.id),
      challenge: nonce,
      expiresAt: later({ at, ms: STAFF_ACCESS_CHALLENGE_TTL_MS }),
      usedAt: null,
      createdAt: at,
    });
    return this.deps.auth.passkeyAssertionOptions({
      userId,
      challenge: approvalChallengeOf(fieldsOf(nonce)),
      credentialIds: [approver.credentialId],
    });
  }

  /**
   * Verifies the marked passkey over the hash of one open nonce and spends that nonce.
   * @throws {PasskeyAssertionRefusedError} when the signature is over anything else or replayed
   */
  async spend({
    assertion,
    ...subject
  }: CeremonySubject & { assertion: PasskeyAssertionResponse }): Promise<SpentApprovalCeremony> {
    const { userId, request, fieldsOf } = subject;
    const requestCreatedAt = request.createdAt;
    const approver = await this.approvers.getApprover({ userId, requestCreatedAt });
    const signedChallenge = assertionChallengeOf({
      clientDataJSON: assertion.response.clientDataJSON,
    });
    const open = await this.deps.challenges.findOpen({
      userId,
      purpose: approvalPurposeOf(request.id),
      at: this.deps.now(),
    });
    const ceremony = open.find(
      (candidate) => approvalChallengeOf(fieldsOf(candidate.challenge)) === signedChallenge,
    );
    if (!ceremony) throw new PasskeyAssertionRefusedError({ reason: "bad_signature" });
    const signedHash = approvalChallengeOf(fieldsOf(ceremony.challenge));
    const signed = await this.deps.auth.verifyPasskeyAssertion({
      userId,
      challenge: signedHash,
      response: assertion,
    });
    this.approvers.assertSignedByApprover({ approver, signed, requestCreatedAt });
    if (!(await this.deps.challenges.claim({ id: ceremony.id, at: this.deps.now() }))) {
      throw new PasskeyAssertionRefusedError({ reason: "bad_signature" });
    }
    return { signed, signedHash, nonce: ceremony.challenge };
  }
}
