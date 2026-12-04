import type { AccountSuspensionApi } from "@langwatch/account-suspension-contract";
import { StaffAccessAuditUnavailableError, StaffAccessIpMismatchError } from "@langwatch/api";
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import {
  type AuthApi,
  type PasskeyAssertionOptions,
  PasskeyAssertionRefusedError,
  type PasskeyAssertionResponse,
} from "@langwatch/auth-contract";
import type { StaffAccessScope } from "@langwatch/authz-contract";
import { namesOrganization, STAFF_ACCESS_SUSPEND_SCOPE } from "@langwatch/authz-contract";
import { generate } from "@langwatch/ksuid";
import type {
  OrganizationApi,
  OrganizationProvisioningSummary,
} from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import {
  accountEmailsMatch,
  StaffAccessAccountEmailMismatchError,
  StaffAccessAlreadyRedeemedError,
  StaffAccessInvalidCodeVerifierError,
  StaffAccessNotFoundError,
  StaffAccessOrganizationNameMismatchError,
  StaffAccessNotConfiguredError,
  StaffAccessRateLimitedError,
  StaffAccessRequestNotPendingError,
  staffAccessApprovalPath,
  StaffCopySameOrganizationError,
  type StaffAccessApprovalView,
  type StaffAccessRedeemed,
  type StaffAccessRequestBody,
  type StaffAccessRequestCreated,
  type StaffAccessRequestStatusAnswer,
  type StaffAccessSessionView,
} from "@langwatch/staff-access-contract";
import type { Instant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";

import type {
  StaffAccessApprovalPasskeyRepository,
  StaffAccessChallengeRepository,
  StaffAccessRequestRepository,
  StaffAccessRequestRow,
} from "../repositories/staff-access.repository.ts";
import { functionsFor } from "../rules/staff-access-function.rules.ts";
import {
  approvalChallengeOf,
  approvalFieldsOf,
  approvalPurposeOf,
  assertionChallengeOf,
  assertPending,
  assertRedeemable,
  freshChallenge,
  isoText,
  later,
  organizationNameMatches,
  namedTargetLines,
  organizationLines,
  pendingRequestRow,
  pkceVerifierMatches,
  STAFF_ACCESS_CHALLENGE_TTL_MS,
  STAFF_ACCESS_RATE_WINDOW_MS,
  STAFF_ACCESS_REQUESTS_PER_HOUR,
  STAFF_ACCESS_SESSION_TTL_MS,
  type StaffAccessApprovalFields,
  typedNameRequired,
} from "../rules/staff-access.rules.ts";
import { StaffAccessApprovalAuditService } from "./staff-access-approval-audit.service.ts";
import { StaffAccessApprovalPasskeyService } from "./staff-access-approval-passkey.service.ts";
import type { StaffAccessNoticeService } from "./staff-access-notice.service.ts";
import { StaffAccessRedemptionService } from "./staff-access-redemption.service.ts";
import type { StaffAccessRequestFactsService } from "./staff-access-request-facts.service.ts";
import type { StaffAccessRequesterService } from "./staff-access-requester.service.ts";
import type { StaffAccessSessionService } from "./staff-access-session.service.ts";
import { StaffAccessSubjectService } from "./staff-access-subject.service.ts";

type RequestDeps = Readonly<{
  requests: StaffAccessRequestRepository;
  challenges: StaffAccessChallengeRepository;
  approvalPasskeys: StaffAccessApprovalPasskeyRepository;
  requesters: StaffAccessRequesterService;
  auth: Pick<
    AuthApi,
    "assertRecentSignIn" | "hasPasskey" | "passkeyAssertionOptions" | "verifyPasskeyAssertion"
  >;
  organizations: Pick<OrganizationApi, "findProvisioningSummary" | "listProvisioningSummaries">;
  projects: Pick<ProjectApi, "listByOrganization">;
  apiKeys: Pick<ApiKeyApi, "mintStaffAccessKey" | "revokeStaffAccessKey">;
  auditLog: Pick<AuditLogApi, "record">;
  users: Pick<UserApi, "findById">;
  accountSuspensions: Pick<AccountSuspensionApi, "previewSuspension" | "findSuspensionBases">;
  notices: StaffAccessNoticeService;
  facts: Pick<StaffAccessRequestFactsService, "changed">;
  sessions: StaffAccessSessionService;
  /** Null when the deployment has none: requests are then refused, since no link can be built. */
  publicBaseUrl: string | null;
  now: () => Instant;
}>;

/** What the operator decided on the approval page. */
type Choice = Readonly<{
  requestId: string;
  spendApproved: boolean;
  typedOrganizationName?: string;
  typedAccountEmail?: string;
}>;

/**
 * Access requests from asking to ending (ADR-202): the agent asks, its owner approves with a
 * passkey over the hash of exactly what the page shows, the agent redeems once with its PKCE
 * verifier for one hour, and any operator can end it. Every transition is one atomic claim.
 */
export class StaffAccessRequestService {
  private readonly credentials: StaffAccessRedemptionService;
  private readonly approvals: StaffAccessApprovalAuditService;
  private readonly subjects: StaffAccessSubjectService;
  private readonly approvers: StaffAccessApprovalPasskeyService;

  private constructor(private readonly deps: RequestDeps) {
    this.credentials = StaffAccessRedemptionService.create(deps);
    this.approvals = StaffAccessApprovalAuditService.create(deps);
    this.subjects = StaffAccessSubjectService.create(deps);
    this.approvers = StaffAccessApprovalPasskeyService.create(deps);
  }

  static create(deps: RequestDeps): StaffAccessRequestService {
    return new StaffAccessRequestService(deps);
  }

  /**
   * @throws {StaffAccessRateLimitedError} past five requests in an hour
   * @throws {StaffAccessNotConfiguredError} when the deployment has no public base URL
   * @throws {StaffAccessIpMismatchError} when the request carries no client address to pin
   * @throws {StaffFunctionUnknownError} for a function name the registry does not hold
   * @throws {StaffFunctionScopeMismatchError} for a function the scopes cannot reach
   */
  async createRequest({
    requesterId,
    ownerUserId,
    body,
    ipAddress,
  }: {
    requesterId: string;
    ownerUserId: string;
    body: StaffAccessRequestBody;
    ipAddress: string | null;
  }): Promise<StaffAccessRequestCreated> {
    const { publicBaseUrl } = this.deps;
    if (!publicBaseUrl) throw new StaffAccessNotConfiguredError();
    if (!ipAddress) throw new StaffAccessIpMismatchError();
    const at = this.deps.now();
    const recent = await this.deps.requests.countSince({
      requesterId,
      since: later({ at, ms: -STAFF_ACCESS_RATE_WINDOW_MS }),
    });
    if (recent >= STAFF_ACCESS_REQUESTS_PER_HOUR) {
      throw new StaffAccessRateLimitedError({ retryAfterMs: STAFF_ACCESS_RATE_WINDOW_MS });
    }
    const functions = functionsFor({ names: body.functions ?? [], scopes: body.scopes });
    const organization = namesOrganization(body.scopes)
      ? await this.resolveOrganization({ organization: body.organization ?? "" })
      : null;
    const counterpart = body.counterpartOrganization
      ? await this.resolveOrganization({ organization: body.counterpartOrganization })
      : null;
    if (counterpart && counterpart.id === organization?.id) {
      throw new StaffCopySameOrganizationError();
    }
    const subjects = await this.subjects.emailsOf({
      ownerUserId,
      userIds: body.subjectUserIds ?? [],
    });
    const row = pendingRequestRow({
      id: generate("staffrequest").toString(),
      requesterId,
      ownerUserId,
      body,
      functions,
      organization,
      counterpart,
      ipAddress,
      at,
    });
    await this.deps.requests.create(row);
    const approvalUrl = `${publicBaseUrl.replace(/\/+$/, "")}${staffAccessApprovalPath({ requestId: row.id })}`;
    const emailed = this.deps.notices.tellOwner({
      ownerUserId,
      subject: "Your agent is waiting for your approval",
      lines: [
        { label: "Approve at", value: approvalUrl },
        ...organizationLines(row),
        { label: "Scopes", value: row.scopes.join(", ") },
        ...(functions.length > 0 ? [{ label: "Functions", value: functions.join(", ") }] : []),
        ...namedTargetLines({ subjects }),
        { label: "Reason", value: row.reason },
        { label: "Machine", value: row.machine },
        { label: "Waits until", value: isoText(row.expiresAt) },
      ],
      idempotencyKey: `staff-access-requested:${row.id}`,
    });
    const recorded = this.deps.facts.changed({ row, change: "requested" });
    await Promise.all([emailed, recorded, this.deps.notices.pushToOwner({ row })]);
    return { requestId: row.id, approvalUrl, expiresAt: isoText(row.expiresAt) };
  }

  /**
   * The requester takes back a request nobody decided yet; its card and link stop working.
   * @throws {StaffAccessRequestNotPendingError} once it was decided, withdrawn or lapsed
   */
  async withdrawRequest({
    requesterId,
    requestId,
  }: {
    requesterId: string;
    requestId: string;
  }): Promise<{ withdrawn: true }> {
    const row = await this.requestOfRequester({ requesterId, requestId });
    const at = this.deps.now();
    assertPending({ row, at });
    if (!(await this.deps.requests.withdraw({ id: row.id, requesterId, at }))) {
      await this.throwUndecidable({ id: row.id });
    }
    await this.deps.facts.changed({ row, change: "withdrawn" });
    return { withdrawn: true };
  }

  async getRequestStatus({
    requesterId,
    requestId,
  }: {
    requesterId: string;
    requestId: string;
  }): Promise<StaffAccessRequestStatusAnswer> {
    const row = await this.requestOfRequester({ requesterId, requestId });
    return {
      requestId: row.id,
      status: this.deps.sessions.statusOf({ row, at: this.deps.now() }),
      expiresAt: isoText(row.expiresAt),
      accessExpiresAt: row.accessExpiresAt ? isoText(row.accessExpiresAt) : null,
    };
  }

  async getApprovalRequest({
    userId,
    requestId,
  }: {
    userId: string;
    requestId: string;
  }): Promise<StaffAccessApprovalView> {
    return this.approvalViewOf(await this.requestOfOwner({ userId, requestId }));
  }

  /**
   * A new ceremony: a stored single-use nonce, hashed with what the page shows and what the
   * operator chose, offered to the operator's approval passkey only.
   * @throws {StaffApprovalPasskeyNotMarkedError} when they marked no passkey for approvals
   * @throws {StaffPasskeyTooNewError} when that passkey is under a day old or newer than the
   *   request
   */
  async approvalOptions({
    userId,
    choice,
  }: {
    userId: string;
    choice: Choice;
  }): Promise<PasskeyAssertionOptions> {
    const { row, fieldsOf } = await this.decidable({ userId, choice });
    const approver = await this.approvers.getApprover({ userId, requestCreatedAt: row.createdAt });
    const at = this.deps.now();
    const nonce = freshChallenge();
    await this.deps.challenges.create({
      id: generate("staffchallenge").toString(),
      userId,
      purpose: approvalPurposeOf(row.id),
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
   * Verifies the approval passkey over the hash of one open nonce, spends that nonce, claims
   * pending -> approving, records the approval in the customer's audit log, and only then
   * confirms approving -> approved. An approving request is never redeemable.
   * @throws {PasskeyAssertionRefusedError} when the signature is over anything else or replayed
   * @throws {StaffAccessAuditUnavailableError} when the audit row or the confirm was not written
   */
  async approve({
    userId,
    choice,
    assertion,
  }: {
    userId: string;
    choice: Choice;
    assertion: PasskeyAssertionResponse;
  }): Promise<StaffAccessApprovalView> {
    const { row, fieldsOf, spendApproved } = await this.decidable({ userId, choice });
    const approver = await this.approvers.getApprover({ userId, requestCreatedAt: row.createdAt });
    const signedChallenge = assertionChallengeOf({
      clientDataJSON: assertion.response.clientDataJSON,
    });
    const open = await this.deps.challenges.findOpen({
      userId,
      purpose: approvalPurposeOf(row.id),
      at: this.deps.now(),
    });
    const ceremony = open.find(
      (candidate) => approvalChallengeOf(fieldsOf(candidate.challenge)) === signedChallenge,
    );
    if (!ceremony) throw new PasskeyAssertionRefusedError({ reason: "bad_signature" });
    const challenge = approvalChallengeOf(fieldsOf(ceremony.challenge));
    const signed = await this.deps.auth.verifyPasskeyAssertion({
      userId,
      challenge,
      response: assertion,
    });
    this.approvers.assertSignedByApprover({
      approver,
      signed,
      requestCreatedAt: row.createdAt,
    });
    if (!(await this.deps.challenges.claim({ id: ceremony.id, at: this.deps.now() }))) {
      throw new PasskeyAssertionRefusedError({ reason: "bad_signature" });
    }
    const claimed = await this.deps.requests.claimApproval({
      id: row.id,
      at: this.deps.now(),
      spendApproved,
      credentialId: signed.credentialId,
      signature: assertion.response.signature,
      signedHash: challenge,
      nonce: ceremony.challenge,
    });
    if (!claimed) await this.throwUndecidable({ id: row.id });

    await this.approvals.recordApproval({ row, userId, spendApproved });
    const confirmed = await this.deps.requests
      .confirmApproval({ id: row.id, at: this.deps.now() })
      .catch(() => false);
    if (!confirmed) {
      await this.approvals.abandonApproval({ id: row.id, userId });
      throw new StaffAccessAuditUnavailableError();
    }

    await this.deps.facts.changed({ row, change: "approved" });
    await this.deps.notices.tellOtherOperators({
      actingUserId: userId,
      subject: "An operator approved staff access",
      lines: [
        ...organizationLines(row),
        { label: "Scopes", value: row.scopes.join(", ") },
        ...(row.functions.length > 0
          ? [{ label: "Functions", value: row.functions.join(", ") }]
          : []),
        ...(row.counterpartOrganizationName
          ? [{ label: "Other organization of the copy", value: row.counterpartOrganizationName }]
          : []),
        { label: "Reason", value: row.reason },
        { label: "Machine", value: row.machine },
        { label: "Runs that spend allowed", value: spendApproved ? "Yes" : "No" },
      ],
      idempotencyKey: `staff-access-approved:${row.id}`,
    });
    return this.approvalViewOf(await this.rowOf({ id: row.id }));
  }

  async deny({
    userId,
    requestId,
  }: {
    userId: string;
    requestId: string;
  }): Promise<StaffAccessApprovalView> {
    const row = await this.requestOfOwner({ userId, requestId });
    if (!(await this.deps.requests.deny({ id: row.id, at: this.deps.now() }))) {
      await this.throwUndecidable({ id: row.id });
    }
    await this.deps.facts.changed({ row, change: "denied" });
    return this.approvalViewOf(await this.rowOf({ id: row.id }));
  }

  /**
   * Redeems an approved request once, for its own requester, from the address the operator
   * approved, with the verifier behind its challenge. A wrong verifier or address spends nothing.
   * The session is pinned to that address.
   * @throws {StaffAccessIpMismatchError} from any other address, or with none
   */
  async redeem({
    requesterId,
    requestId,
    codeVerifier,
    ipAddress,
  }: {
    requesterId: string;
    requestId: string;
    codeVerifier: string;
    ipAddress: string | null;
  }): Promise<StaffAccessRedeemed> {
    const row = await this.requestOfRequester({ requesterId, requestId });
    const at = this.deps.now();
    assertRedeemable({ row, at });
    if (!ipAddress || ipAddress !== row.requestIp) throw new StaffAccessIpMismatchError();
    if (!pkceVerifierMatches({ verifier: codeVerifier, challenge: row.codeChallenge })) {
      throw new StaffAccessInvalidCodeVerifierError();
    }
    const accessExpiresAt = later({ at, ms: STAFF_ACCESS_SESSION_TTL_MS });
    const redeemed = await this.deps.requests.redeem({
      id: row.id,
      requesterId,
      at,
      pinnedIp: ipAddress,
      accessExpiresAt,
    });
    if (!redeemed) {
      assertRedeemable({ row: await this.rowOf({ id: row.id }), at });
      throw new StaffAccessAlreadyRedeemedError();
    }

    let redeemedAnswer: StaffAccessRedeemed;
    try {
      redeemedAnswer = await this.credentials.mintCredentials({ row, accessExpiresAt });
    } catch (error) {
      await this.deps.sessions.endSession({ row, byUserId: null, cause: "mint_failed" });
      throw error;
    }
    await this.deps.facts.changed({ row, change: "redeemed" });
    await this.deps.notices.tellOtherOperators({
      actingUserId: row.ownerUserId,
      subject: "An agent started a staff access session",
      lines: [
        ...organizationLines(row),
        { label: "Scopes", value: row.scopes.join(", ") },
        { label: "Machine", value: row.machine },
        { label: "Address", value: ipAddress },
        { label: "Ends", value: isoText(accessExpiresAt) },
      ],
      idempotencyKey: `staff-access-redeemed:${row.id}`,
    });
    return redeemedAnswer;
  }

  /** Every check a decision needs, then the fields it signs with a ceremony's nonce. */
  private async decidable({ userId, choice }: { userId: string; choice: Choice }): Promise<{
    row: StaffAccessRequestRow;
    fieldsOf: (nonce: string) => StaffAccessApprovalFields;
    spendApproved: boolean;
  }> {
    const row = await this.requestOfOwner({ userId, requestId: choice.requestId });
    const scopes = row.scopes as StaffAccessScope[];
    assertPending({ row, at: this.deps.now() });
    const spendApproved = choice.spendApproved && scopes.includes("org:support");
    if (
      typedNameRequired({ scopes, spendApproved }) &&
      !organizationNameMatches({
        typed: choice.typedOrganizationName,
        actual: row.organizationName,
      })
    ) {
      throw new StaffAccessOrganizationNameMismatchError();
    }
    if (scopes.includes(STAFF_ACCESS_SUSPEND_SCOPE)) {
      const subjects = await Promise.all(
        row.subjectUserIds.map((id) => this.deps.users.findById({ id })),
      );
      const actual = subjects.map((subject) => subject?.email ?? null);
      if (!accountEmailsMatch({ typed: choice.typedAccountEmail, actual })) {
        throw new StaffAccessAccountEmailMismatchError();
      }
    }
    const subjectBases = await this.deps.accountSuspensions.findSuspensionBases({
      userIds: row.subjectUserIds,
    });
    const fieldsOf = (nonce: string) =>
      approvalFieldsOf({ row, spendApproved, subjectBases, nonce });
    return { row, fieldsOf, spendApproved };
  }

  private async throwUndecidable({ id }: { id: string }): Promise<never> {
    assertPending({ row: await this.rowOf({ id }), at: this.deps.now() });
    throw new StaffAccessRequestNotPendingError();
  }

  private async resolveOrganization({
    organization,
  }: {
    organization: string;
  }): Promise<OrganizationProvisioningSummary> {
    const byId = await this.deps.organizations.findProvisioningSummary(organization);
    if (byId) return byId;
    const all = await this.deps.organizations.listProvisioningSummaries();
    const bySlug = all.find((summary) => summary.slug === organization);
    if (!bySlug) throw new StaffAccessNotFoundError();
    return bySlug;
  }

  private async rowOf({ id }: { id: string }): Promise<StaffAccessRequestRow> {
    const [row] = await this.deps.requests.findById({ id });
    if (!row) throw new StaffAccessNotFoundError();
    return row;
  }

  private async requestOfOwner({
    userId,
    requestId,
  }: {
    userId: string;
    requestId: string;
  }): Promise<StaffAccessRequestRow> {
    const [row] = await this.deps.requests.findById({ id: requestId });
    if (!row || row.ownerUserId !== userId) throw new StaffAccessNotFoundError();
    return row;
  }

  private async requestOfRequester({
    requesterId,
    requestId,
  }: {
    requesterId: string;
    requestId: string;
  }): Promise<StaffAccessRequestRow> {
    const [row] = await this.deps.requests.findById({ id: requestId });
    if (!row || row.requesterId !== requesterId) throw new StaffAccessNotFoundError();
    return row;
  }

  /** Only ever answered to the request's owner. */
  private async approvalViewOf(row: StaffAccessRequestRow): Promise<StaffAccessApprovalView> {
    const [view] = await this.deps.sessions.viewsOf({
      rows: [row],
      viewerUserId: row.ownerUserId,
    });
    const scopes = row.scopes as StaffAccessScope[];
    return {
      ...(view as StaffAccessSessionView),
      typedNameRequired: {
        withSpend: typedNameRequired({ scopes, spendApproved: scopes.includes("org:support") }),
        withoutSpend: typedNameRequired({ scopes, spendApproved: false }),
      },
      spendOffered: scopes.includes("org:support"),
      copyGrant: row.copyGrant,
      typedAccountEmailRequired: scopes.includes(STAFF_ACCESS_SUSPEND_SCOPE),
      suspendPreviews:
        row.subjectUserIds.length > 0
          ? await this.subjects.getPreviews({
              ownerUserId: row.ownerUserId,
              userIds: row.subjectUserIds,
            })
          : null,
    };
  }
}
