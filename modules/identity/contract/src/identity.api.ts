import { moduleApi } from "@langwatch/module";
import type { BetterAuthOptions } from "better-auth";
import type { AdapterFactory, DBAdapter } from "better-auth/adapters";
import type { z } from "zod";

import type {
  AccountIdentifier,
  AdoptionRetirement,
  EmailIdentifierAdded,
  RetireWaysInAfterAdoptionInput,
  VerifyProvedAddressInput,
  MethodsLastUsed,
} from "./account-identifiers.ts";
import type {
  AttachIdentifierCommandData,
  DetachIdentifierCommandData,
  EraseUserCommandData,
  IdentityFact,
  IdentityFactInput,
  MarkPrimaryCommandData,
  ProposeLinkCommandData,
  VerifyIdentifierCommandData,
} from "./facts.ts";
import type {
  DomainJoinSetting,
  JoinerRole,
  JoinLookupDecision,
  JoinOffer,
} from "./features/join-request/join-matching.ts";
import type {
  ApproveJoinCommandData,
  ExpireJoinCommandData,
  RejectJoinCommandData,
  RequestJoinCommandData,
  WithdrawJoinCommandData,
} from "./features/join-request/join-request-commands.ts";
import type { identityDomainAdmissionSchema } from "./features/join-request/join-request.responses.ts";
import type {
  JoinRequestAggregateState,
  JoinRequestFactInput,
  JoinRequestOrigin,
} from "./features/join-request/join-request.ts";
import type {
  ConfirmMfaCommandData,
  ConsumeBackupCodeCommandData,
  DisableMfaCommandData,
  EnrollMfaCommandData,
  ExpireMfaEnrollmentCommandData,
  RecordMfaVerificationFailureCommandData,
  RegenerateBackupCodesCommandData,
  MfaFactInput,
} from "./features/mfa/mfa.ts";
import type { RoutingDecision } from "./features/signin/signin-routing.ts";
import type {
  BreakGlassBinding,
  BreakGlassCandidateView,
  BreakGlassGrantView,
} from "./features/sso-arrival/break-glass.ts";
import type {
  SsoArrivingUser,
  SsoAssertionDecision,
  SsoTestArrivalStanding,
  SsoUserResolution,
  SsoUserResolutionInput,
} from "./features/sso-arrival/sso-admission.ts";
import type {
  SsoMigrationAccountLinkDecision,
  SsoMigrationAuthenticationDecision,
  SsoMigrationView,
} from "./features/sso-arrival/sso-migration.ts";
import type {
  ActivateConnectionCommandData,
  ApproveDomainClaimCommandData,
  AttestDomainCommandData,
  ClaimDomainCommandData,
  CompleteTeardownCommandData,
  DiscardConnectionCommandData,
  GrandfatherConnectionCommandData,
  RegisterConnectionCommandData,
  RejectDomainClaimCommandData,
  RequestTeardownCommandData,
  RequestVerificationCommandData,
  ResumeConnectionCommandData,
  SuspendConnectionCommandData,
  VerifyDomainCommandData,
} from "./features/sso-connection/connection-commands.ts";
import type {
  SsoArrivalPolicy,
  SsoConnectionFactInput,
  SsoConnectionLifecycleState,
  SsoDomainVerification,
  SsoMigrationRoute,
  SsoVerificationCeremonyMethod,
} from "./features/sso-connection/connection.ts";
import type {
  OrganizationSsoConnection,
  SsoConnectionHistoryEntryView,
} from "./features/sso-connection/sso-connection-history.ts";
import type {
  SsoIdentityProviderView,
  SsoIdpRegistration,
  SsoIdpUpdate,
} from "./features/sso-connection/sso-idp-registration.ts";
import type {
  SsoConnectionRemoval,
  SsoSetupCommand,
  SsoSetupView,
} from "./features/sso-connection/sso-setup.ts";
import type {
  SelfServeActor,
  SelfServeIssuedDnsRecord,
  SsoDomainReproofOutcome,
} from "./features/sso-domain/sso-domain-proof.ts";
import type { VerifiedUserDomain } from "./identity-lookup.ts";
import type { VerifiedEmailsResolution } from "./matchable-emails.ts";
import type { RefusedSignInClassification, RefusedSignInInput } from "./refused-sign-in.ts";
import type { SessionClaims, SessionClaimsMintInput } from "./session-claims.ts";
import type { OrganizationMfaStanding } from "./two-step-verification.ts";

/** The identifier-backed address, or the instruction to keep the legacy `User.email` (ADR-146). */
export type IdentityEmailResolution = { kind: "resolved"; email: string } | { kind: "keep_legacy" };

/** Portable read capability for the identifier-backed email fork. */
export abstract class IdentityEmailService {
  abstract resolveEmail(input: { userId: string }): Promise<IdentityEmailResolution>;
}

/** One address-lock reaper pass (ADR-116 §6). */
export interface IdentityNewbornSweepSummary {
  locksReaped: number;
}

/** The operator issuing a admin SSO command, as the surface knows them. */
export interface IdentityOperatorActor {
  userId: string;
}

/** One SSO connection, shaped for the admin read surface. */
export interface IdentityAdminSsoConnection {
  connectionId: string;
  organizationId: string;
  organizationName: string | null;
  type: string;
  state: SsoConnectionLifecycleState;
  claimedDomains: string[];
  approvedDomains: string[];
  verifiedDomains: string[];
  /** What proved each domain. Not its ADR-123 condition: the admin
   *  surface does not carry one yet. */
  domainVerifications: Pick<
    SsoDomainVerification,
    "domain" | "method" | "actorId" | "verifiedAtMs"
  >[];
  providerId: string;
  issuer: string | null;
  /** Who the connection admits, as the aggregate holds it. */
  arrivalPolicy: SsoArrivalPolicy;
  /** DERIVED from the arrival policy: `admit` and nothing else. Kept beside
   *  it for one release, for readers written before the policy existed. */
  allowsJit: boolean;
  source: string;
  testLoginAccountId: string | null;
  rejection: { domain: string; note: string } | null;
  pendingVerificationDomain: string | null;
  /** When the ceremony in flight stops proving anything; null when none is
   *  in flight, or when it does not expire. */
  pendingVerificationExpiresAtMs: number | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface IdentityAdminSsoConnectionList {
  connections: IdentityAdminSsoConnection[];
  total: number;
}

/** The identity guards: heads, users and the address lock (ADR-116 §6). */
export interface IdentityGuardsApi {
  attachIdentifier(data: AttachIdentifierCommandData): Promise<IdentityFactInput[]>;
  verifyIdentifier(data: VerifyIdentifierCommandData): Promise<IdentityFactInput[]>;
  markPrimary(data: MarkPrimaryCommandData): Promise<IdentityFactInput[]>;
  detachIdentifier(data: DetachIdentifierCommandData): Promise<IdentityFactInput[]>;
  eraseUser(data: EraseUserCommandData): Promise<IdentityFactInput[]>;
  proposeLink(data: ProposeLinkCommandData): Promise<IdentityFactInput[]>;
}

/** The MFA enrolment guards. */
export interface MfaGuardsApi {
  enrollMfa(data: EnrollMfaCommandData): Promise<MfaFactInput[]>;
  confirmMfa(data: ConfirmMfaCommandData): Promise<MfaFactInput[]>;
  expireMfaEnrollment(data: ExpireMfaEnrollmentCommandData): Promise<MfaFactInput[]>;
  disableMfa(data: DisableMfaCommandData): Promise<MfaFactInput[]>;
  consumeBackupCode(data: ConsumeBackupCodeCommandData): Promise<MfaFactInput[]>;
  regenerateBackupCodes(data: RegenerateBackupCodesCommandData): Promise<MfaFactInput[]>;
  recordVerificationFailure(data: RecordMfaVerificationFailureCommandData): Promise<MfaFactInput[]>;
}

/** The one identifier write surface every ledger command stages through. */
export interface IdentityLedgerApi {
  attachIdentifier(input: AttachIdentifierCommandData): Promise<IdentityFact[]>;
  verifyIdentifier(input: VerifyIdentifierCommandData): Promise<IdentityFact[]>;
  markPrimary(input: MarkPrimaryCommandData): Promise<IdentityFact[]>;
  detachIdentifier(input: DetachIdentifierCommandData): Promise<IdentityFact[]>;
  eraseUser(input: EraseUserCommandData): Promise<IdentityFact[]>;
  proposeLink(input: ProposeLinkCommandData): Promise<IdentityFact[]>;
}

/** The `Account` fields a ceremony reads. Structural: not better-auth's own row type. */
export interface IdentityCeremonyAccountRow {
  id?: unknown;
  userId?: unknown;
  providerId?: unknown;
  issuer?: unknown;
  accountId?: unknown;
  createdAt?: unknown;
}

/** Whether the account-create ceremony pinned the row id Better Auth must write. */
export type IdentityCeremonyAccountPin = { pinned: true; data: { id: string } } | { pinned: false };

/** What a Better Auth row write means in identity terms; no-ops for a user not yet latched. */
export interface IdentityCeremoniesApi {
  /** A `User` row is about to be deleted: erase their identifiers. */
  beforeUserDelete(user: { id: string }): Promise<void>;
  /** An `Account` row is about to be created: attach its identifier and pin the row id. */
  createAccountIdentifier(account: IdentityCeremonyAccountRow): Promise<IdentityCeremonyAccountPin>;
  /** An `Account` row is about to be deleted: detach what it mirrors. */
  beforeAccountDelete(account: IdentityCeremonyAccountRow): Promise<void>;
}

/** The address-lock reaper (ADR-116 §6). */
export interface IdentityNewbornSweepApi {
  runPass(): Promise<IdentityNewbornSweepSummary>;
}

/** The join-request read guards. */
export interface JoinRequestGuardsApi {
  requestJoin(data: RequestJoinCommandData): Promise<JoinRequestFactInput[]>;
  approveJoin(data: ApproveJoinCommandData): Promise<JoinRequestFactInput[]>;
  rejectJoin(data: RejectJoinCommandData): Promise<JoinRequestFactInput[]>;
  withdrawJoin(data: WithdrawJoinCommandData): Promise<JoinRequestFactInput[]>;
  expireJoin(data: ExpireJoinCommandData): Promise<JoinRequestFactInput[]>;
}

/** The two wake-driven join-request mails. */
export interface JoinRequestNotificationApi {
  requestStillWaiting(args: { joinRequestId: string; organizationId: string }): Promise<void>;
  requestExpired(args: {
    joinRequestId: string;
    organizationId: string;
    requesterUserId: string;
  }): Promise<void>;
}

/** The SSO connection write guards. */
export interface SsoConnectionGuardsApi {
  registerConnection(data: RegisterConnectionCommandData): Promise<SsoConnectionFactInput[]>;
  grandfatherConnection(data: GrandfatherConnectionCommandData): Promise<SsoConnectionFactInput[]>;
  claimDomain(data: ClaimDomainCommandData): Promise<SsoConnectionFactInput[]>;
  approveDomainClaim(data: ApproveDomainClaimCommandData): Promise<SsoConnectionFactInput[]>;
  rejectDomainClaim(data: RejectDomainClaimCommandData): Promise<SsoConnectionFactInput[]>;
  discardConnection(data: DiscardConnectionCommandData): Promise<SsoConnectionFactInput[]>;
  requestVerification(data: RequestVerificationCommandData): Promise<SsoConnectionFactInput[]>;
  attestDomain(data: AttestDomainCommandData): Promise<SsoConnectionFactInput[]>;
  verifyDomain(data: VerifyDomainCommandData): Promise<SsoConnectionFactInput[]>;
  activateConnection(data: ActivateConnectionCommandData): Promise<SsoConnectionFactInput[]>;
  suspendConnection(data: SuspendConnectionCommandData): Promise<SsoConnectionFactInput[]>;
  resumeConnection(data: ResumeConnectionCommandData): Promise<SsoConnectionFactInput[]>;
  requestTeardown(data: RequestTeardownCommandData): Promise<SsoConnectionFactInput[]>;
  completeTeardown(data: CompleteTeardownCommandData): Promise<SsoConnectionFactInput[]>;
}

/** The one SSO connection write surface an operator and the pipeline share. */
export interface SsoConnectionApi {
  registerConnection(input: RegisterConnectionCommandData): Promise<unknown[]>;
  claimDomain(input: ClaimDomainCommandData): Promise<unknown[]>;
  approveDomainClaim(input: ApproveDomainClaimCommandData): Promise<unknown[]>;
  rejectDomainClaim(input: RejectDomainClaimCommandData): Promise<unknown[]>;
  discardConnection(input: DiscardConnectionCommandData): Promise<unknown[]>;
  requestVerification(input: RequestVerificationCommandData): Promise<unknown[]>;
  attestDomain(input: AttestDomainCommandData): Promise<unknown[]>;
  verifyDomain(input: VerifyDomainCommandData): Promise<unknown[]>;
  activateConnection(input: ActivateConnectionCommandData): Promise<unknown[]>;
  suspendConnection(input: SuspendConnectionCommandData): Promise<unknown[]>;
  resumeConnection(input: ResumeConnectionCommandData): Promise<unknown[]>;
  requestTeardown(input: RequestTeardownCommandData): Promise<unknown[]>;
  completeTeardown(input: CompleteTeardownCommandData): Promise<unknown[]>;
  grandfatherConnection(input: GrandfatherConnectionCommandData): Promise<unknown[]>;
}

/**
 * The SSO connections an organization holds, read by a peer module. Identity
 * owns these rows; nobody else queries them.
 */
export interface SsoConnectionReadsApi {
  findForOrganization(args: { organizationId: string }): Promise<OrganizationSsoConnection[]>;
  /** What one of the organization's connections speaks to. Asked by a peer
   *  holding rows stamped with the provider rather than the connection, so it
   *  never has to be told a name identity owns. */
  getProvider(args: {
    organizationId: string;
    connectionId: string;
  }): Promise<SsoConnectionProviderReading>;
  /** Which organization governs a connection. Asked by the peer that holds
   *  only the connection the sign-in router chose. Throws when no connection
   *  answers to that id. */
  getOrganization(args: { connectionId: string }): Promise<{ organizationId: string }>;
}

/** One connection, named the way the rows a peer owns were stamped. */
export interface SsoConnectionProviderReading {
  connectionId: string;
  providerId: string;
}

/**
 * The issuers registered connections speak to, keyed the two ways a sign-in
 * request can name one. Registering an issuer IS the declaration that this
 * installation may talk to that address (ADR-117 §5).
 */
export interface SsoIssuerDirectoryApi {
  findIssuersForConnection(args: { connectionId: string }): Promise<string[]>;
  /** The issuer of the connection that proved this domain. Empty where the
   *  domain is unproved, or its connection is not one anybody may dial. */
  findIssuersForDomain(args: { domain: string }): Promise<string[]>;
  /** The origins these issuers' discovery documents serve their endpoints
   *  from, each public https (Google's `*.googleapis.com`, a Cognito hosted
   *  UI). Empty for an issuer that has no document or does not answer. */
  findEndpointOrigins(args: { issuers: readonly string[] }): Promise<string[]>;
}

/**
 * One connection's own history, in words. Both the organization's page and
 * the back office read through this: who may reach it is the transport's
 * question, and the organization it is scoped to the caller's.
 */
export interface SsoConnectionHistoryApi {
  getHistory(args: {
    organizationId: string;
    connectionId: string;
    limit?: number;
  }): Promise<SsoConnectionHistoryEntryView[]>;
}

/** The admin read/write surface over SSO connections. */
export interface SsoConnectionAdminApi {
  list(args: {
    page: number;
    pageSize: number;
    search?: string;
  }): Promise<IdentityAdminSsoConnectionList>;
  findById(args: { connectionId: string }): Promise<IdentityAdminSsoConnection | null>;
  /** One connection's history, the organization resolved from the connection
   *  rather than taken from the caller. Null for one that does not exist. */
  findHistory(args: {
    connectionId: string;
    limit?: number;
  }): Promise<SsoConnectionHistoryEntryView[] | null>;
  registerConnection(args: {
    organizationId: string;
    type: string;
    providerId: string;
    issuer: string | null;
    /** The legacy boolean, read only when no policy was stated. */
    allowsJit: boolean;
    arrivalPolicy?: SsoArrivalPolicy;
    operator: IdentityOperatorActor;
  }): Promise<{ connectionId: string }>;
  claimDomain(args: {
    organizationId: string;
    connectionId: string;
    operator: IdentityOperatorActor;
    domain: string;
  }): Promise<void>;
  approveDomainClaim(args: {
    organizationId: string;
    connectionId: string;
    operator: IdentityOperatorActor;
    domain: string;
  }): Promise<void>;
  rejectDomainClaim(args: {
    organizationId: string;
    connectionId: string;
    operator: IdentityOperatorActor;
    domain: string;
    note: string;
  }): Promise<void>;
  attestDomain(args: {
    organizationId: string;
    connectionId: string;
    operator: IdentityOperatorActor;
    domain: string;
    evidenceRef: string;
    note: string;
  }): Promise<void>;
  activateConnection(args: {
    organizationId: string;
    connectionId: string;
    operator: IdentityOperatorActor;
    testLoginAccountId: string;
  }): Promise<void>;
  suspendConnection(args: {
    organizationId: string;
    connectionId: string;
    operator: IdentityOperatorActor;
    reason: string | null;
  }): Promise<void>;
  resumeConnection(args: {
    organizationId: string;
    connectionId: string;
    operator: IdentityOperatorActor;
  }): Promise<void>;
  requestTeardown(args: {
    organizationId: string;
    connectionId: string;
    operator: IdentityOperatorActor;
    reason: string | null;
    graceMs: number;
  }): Promise<void>;
}

/** One domain, on one connection, at one administrator's hand. */
export interface SsoDomainCeremonyCommand {
  organizationId: string;
  connectionId: string;
  domain: string;
  actor: SelfServeActor;
}

/** A claim or an ask to prove, with how this organization proves a domain: the
 *  setup surface's answer, which the guards check again rather than trust. */
export interface SsoDomainProvingCommand extends SsoDomainCeremonyCommand {
  proof: SsoVerificationCeremonyMethod;
}

/**
 * The domain ceremony an administrator runs themselves (ADR-123, D05 tiers 2 and 3).
 * Where the licence is the proof a claim is verified at once; elsewhere a claim
 * somebody else proved waits for a person, and the rest is what the domain publishes.
 */
export interface SsoDomainCeremonyApi {
  claimDomain(
    command: SsoDomainProvingCommand,
  ): Promise<{ waitsForReview: boolean; disputed: boolean; verified: boolean }>;
  /** The record to publish, with its value answered once; `proved` where the licence proves it. */
  proveDomain(
    command: SsoDomainProvingCommand,
  ): Promise<{ proved: true } | { proved: false; record: SelfServeIssuedDnsRecord }>;
  checkDomainRecord(command: SsoDomainCeremonyCommand): Promise<{ proved: true }>;
  checkDomainFile(command: SsoDomainCeremonyCommand): Promise<{ proved: true }>;
  /** Takes a domain back out. Refused for a VERIFIED domain on a connection
   *  that is deciding sign-in — that connection is removed, not tidied. */
  removeDomain(command: SsoDomainCeremonyCommand): Promise<void>;
}

/**
 * The re-proof sweep (ADR-123): one pass over the domains proved by a
 * published record or file, re-read where that evidence lives.
 */
export interface SsoDomainReproofApi {
  sweep(): Promise<SsoDomainReproofOutcome>;
}

/**
 * The way back in (D05, ADR-117 §5): a named person who can still sign in
 * when the identity provider cannot. Never plan-gated, and never
 * self-served — the grantor is the actor, never an argument.
 */
export interface SsoBreakGlassApi {
  /** Every grant the organization has held, newest rows included, with who
   *  holds each one. */
  findGrants(args: { organizationId: string }): Promise<BreakGlassGrantView[]>;
  /** Who one can be granted to: the organization's administrators. */
  findCandidates(args: { organizationId: string }): Promise<BreakGlassCandidateView[]>;
  grant(args: {
    organizationId: string;
    userId: string;
    actor: SelfServeActor;
    expiresAtMs: number;
  }): Promise<BreakGlassBinding>;
  /** Extends one by writing a new grant that names the old, so the date the
   *  previous one ended stays readable. */
  renew(args: {
    organizationId: string;
    bindingId: string;
    actor: SelfServeActor;
    expiresAtMs: number;
  }): Promise<{ renewed: BreakGlassBinding; replaced: BreakGlassBinding }>;
  /** Ends one now. Refused while it is a live connection's only way back in. */
  revoke(args: { organizationId: string; bindingId: string }): Promise<BreakGlassBinding>;
}

/**
 * Where one organization's setup journey stands (D05, ADR-123). A read: every
 * verb the journey presses is a command on one of the surfaces above.
 */
export interface SsoSetupApi {
  getSetup(args: { organizationId: string }): Promise<SsoSetupView>;
  /** One organization's cutover, paged: `getSetup` carries the first page of
   *  stragglers, and this is how the section asks for the rest. `migration`
   *  is null when the organization is running none. */
  getMigrationProgress(args: {
    organizationId: string;
    connectionId?: string;
    cursor: string | null;
    limit: number;
  }): Promise<{ migration: SsoMigrationView | null }>;
}

/**
 * The verbs the setup journey presses. Every one names the administrator it
 * is for; none of them takes an actor the caller made up.
 */
export interface SsoSetupCommandsApi {
  register(args: {
    organizationId: string;
    actor: SelfServeActor;
    /** What the administrator calls this provider. */
    providerId: string;
    registration: SsoIdpRegistration;
  }): Promise<{ connectionId: string }>;
  /** The direct replacement for a grandfathered connection, carrying over
   *  the domains it has already proved. */
  startLegacyMigration(args: {
    organizationId: string;
    actor: SelfServeActor;
    legacyConnectionId: string;
    providerId: string;
    registration: SsoIdpRegistration;
  }): Promise<{ connectionId: string }>;
  /** Which of a migration pair decides ordinary sign-ins. */
  selectMigrationRoute(args: SsoSetupCommand & { route: SsoMigrationRoute }): Promise<void>;
  /** The word on the card; nothing routes on it. */
  rename(args: SsoSetupCommand & { name: string }): Promise<void>;
  /** The connection's current identity provider settings, for the edit form.
   *  Null for one with none of its own (a grandfathered one). Never the secret. */
  getIdentityProvider(args: {
    organizationId: string;
    connectionId: string;
  }): Promise<SsoIdentityProviderView>;
  /** Replaces what the connection dials, keeping its id and so the redirect
   *  address at the provider. Checked exactly as a registration is. */
  updateIdentityProvider(args: SsoSetupCommand & { idp: SsoIdpUpdate }): Promise<void>;
  setArrivals(args: SsoSetupCommand & { arrivalPolicy: SsoArrivalPolicy }): Promise<void>;
  /** Takes the connection live on the strength of the test sign-in it
   *  recorded: the account is resolved here, never supplied by a caller. */
  activate(args: SsoSetupCommand): Promise<void>;
  /** Finishes the cutover: refused by name while anything still says it is
   *  premature, and resumable after an interrupted attempt. */
  finalizeLegacyMigration(args: SsoSetupCommand): Promise<void>;
  discardConnection(args: SsoSetupCommand): Promise<void>;
  /** Which removal this is comes from where the connection stands. */
  removeConnection(
    args: SsoSetupCommand & { reason: string | null; graceMs: number },
  ): Promise<{ removal: SsoConnectionRemoval }>;
}

/**
 * Whether an assertion may become a session at all — asked BEFORE anything
 * links it to a person, because deciding membership first was an account
 * takeover (ADR-117 §5).
 */
export interface SsoAssertionApi {
  decide(args: {
    providerId: string;
    accountId?: string;
    email: string | null | undefined;
  }): Promise<SsoAssertionDecision>;
  /** Which existing person an assertion `decide` admitted signs in as, asked
   *  after it and never instead of it (specs/identity/scim-sso-signin.feature). */
  resolveUser(args: SsoUserResolutionInput): Promise<SsoUserResolution>;
  /** Whether the organization that proved the address's domain pins the upstream connection
   *  this broker subject came through; only then is a brokered SAML address verified (ADR-096). */
  isBrokeredAddressProved(args: {
    subject: string;
    email: string | null | undefined;
  }): Promise<boolean>;
}

/**
 * Which connection a callback belongs to while an organization is cutting
 * over. Asked before the account row is written, because a pair's two sides
 * are two providers for one person and the arrival has to name the right one.
 */
export interface SsoMigrationCallbackApi {
  decideAccountLink(args: {
    userId: string;
    account: { providerId: string; accountId: string };
    /** The other federated accounts this person holds, from the module that
     *  owns them: identity decides, auth supplies its own rows. */
    otherAccounts: readonly { providerId: string; accountId: string }[];
  }): Promise<SsoMigrationAccountLinkDecision>;
  /**
   * Whether the way in this callback used still authenticates, asked once the
   * person is known and before the session exists. Records the sign-in against
   * the connection it belongs to, which is what a cutover counts stragglers by.
   */
  authorizeAndRecordAuthentication(args: {
    userId: string;
    /** better-auth's own endpoint path, which names the callback. */
    callbackPath: string | undefined;
    /** The federated accounts this person holds, from the module that owns
     *  them: identity decides, auth supplies its own rows. */
    accounts: readonly { providerId: string; accountId: string }[];
  }): Promise<SsoMigrationAuthenticationDecision>;
}

/**
 * The trail a connection's sign-ins leave. Asked by whoever hosts the
 * sign-in door, which knows the provider and the person and nothing else:
 * a provider naming no connection records nothing.
 */
export interface SsoAuthenticationActivityApi {
  record(args: {
    connectionId: string;
    userId: string;
    /** The subject the provider asserted, when the door knew it. */
    providerAccountId?: string | null;
  }): Promise<void>;
}

/**
 * What a connection's arrival answer does once the session exists. The
 * account and session are already committed, so an admission that fails is
 * reported, never turned into a refused sign-in.
 */
export interface SsoArrivalApi {
  admit(args: SsoArrivalAdmission): Promise<void>;
}

/**
 * One arrival a connection admits: who arrived, through which connection and domain, the account
 * row the sign-in wrote (the link the proof keeps), and the address the provider asserted in this
 * very sign-in, null when the request carried none. Only that address is ever confirmed.
 */
export type SsoArrivalAdmission = {
  user: SsoArrivingUser;
  connectionId: string;
  domain: string;
  account: Readonly<{ providerId: string; accountId: string }>;
  assertedEmail: string | null;
  /** The session this very sign-in minted, once committed: the one an adoption's endings keep. */
  mintedSessionId?: string;
};

/** A member a matching domain admitted, and whether the policy did it with nobody approving. */
export type IdentityDomainAdmission = z.infer<typeof identityDomainAdmissionSchema>;

/** Who a domain admitted to an organization (D12), for the members list's provenance. */
export interface JoinAdmissionsApi {
  findForMembers(args: {
    organizationId: string;
    userIds: readonly string[];
  }): Promise<IdentityDomainAdmission[]>;
}

/** Both values and both domain lists of a saved joining setting, for its audit row. */
export interface JoinSettingChange {
  previous: DomainJoinSetting;
  next: DomainJoinSetting;
  previousDomains: readonly string[];
  nextDomains: readonly string[];
  previousJoinerRole: JoinerRole;
  nextJoinerRole: JoinerRole;
}

/**
 * The join-request ledger (D12, ADR-117): the lookup, the offer, the ask, the
 * admins' answers and the setting behind them. `identity.joinRequests.*` serves the door.
 */
export interface JoinRequestsApi {
  lookup(args: { userId: string; verifiedEmail: string | null }): Promise<JoinLookupDecision>;
  offerForSignedInUser(args: {
    userId: string;
    verifiedEmail: string | null;
  }): Promise<JoinLookupDecision>;
  dismissOffer(args: { userId: string; verifiedEmail: string | null }): Promise<void>;
  joinAutomaticallyIfAdmitted(args: {
    userId: string;
    verifiedEmail: string | null;
    /** Where the arrival was made (ADR-171 v6); absent is `web`. */
    origin?: JoinRequestOrigin;
  }): Promise<{ organization: JoinOffer | null }>;
  request(args: {
    userId: string;
    verifiedEmail: string | null;
    organizationId: string;
    /** Where the ask was made (ADR-171 v6); absent is `web`. */
    origin?: JoinRequestOrigin;
  }): Promise<{ joinRequestId: string; state: "PENDING" | "APPROVED" }>;
  withdraw(args: { joinRequestId: string; userId: string }): Promise<void>;
  approve(args: {
    joinRequestId: string;
    organizationId: string;
    adminUserId: string;
  }): Promise<void>;
  reject(args: {
    joinRequestId: string;
    organizationId: string;
    adminUserId: string;
  }): Promise<void>;
  resolveByInvitation(args: {
    userId: string;
    organizationId: string;
    inviteId: string;
  }): Promise<void>;
  withdrawOnInvitationAccepted(args: { userId: string; organizationId: string }): Promise<void>;
  /** Audited against `actorUserId`, the administrator who saved it. */
  setJoining(args: {
    organizationId: string;
    domainJoin: DomainJoinSetting;
    domains: readonly string[];
    /** Absent keeps the seat already set (ADR-171). */
    joinerRole?: JoinerRole;
    actorUserId: string;
  }): Promise<JoinSettingChange>;
  readJoining(args: {
    organizationId: string;
  }): Promise<{ domainJoin: DomainJoinSetting; joinDomains: string[]; joinerRole: JoinerRole }>;
  pendingForOrganization(args: { organizationId: string }): Promise<JoinRequestAggregateState[]>;
  automaticJoinsForOrganization(args: {
    organizationId: string;
  }): Promise<JoinRequestAggregateState[]>;
  pendingForUser(args: { userId: string }): Promise<JoinRequestAggregateState[]>;
}

/**
 * Where a person who belongs to no organization stands: not testing anything,
 * for almost everybody — and the connection an administrator's mandatory test
 * sign-in went through, which happened before it could admit anybody.
 */
export interface SsoTestArrivalApi {
  standingFor(args: { userId: string }): Promise<SsoTestArrivalStanding>;
}

/** The address-lock reservations the identity ledger claims and releases. */
export interface IdentityReservationsApi {
  claim(args: {
    normalizedValue: string;
    userId: string;
    identifierId: string;
    commandId: string;
  }): Promise<{
    normalizedValue: string;
    userId: string;
    identifierId: string;
    commandId: string;
  }>;
  release(args: { userId: string; holdingIdentifierIds: readonly string[] }): Promise<number>;
  reapOrphans(): Promise<number>;
}

/**
 * The capabilities identity publishes across a package boundary today: email
 * fork read, guard services, address-lock reservations, newborn
 * reconciliation, user-migration registry, SSO admin connection writer.
 */
export interface IdentityApi {
  /** Where one person stands with one organization's second-factor requirement, on this session. */
  getOrganizationMfaStanding(input: {
    userId: string;
    organizationId: string;
    sessionId: string | null;
  }): Promise<OrganizationMfaStanding>;
  /** Every domain these people proved, one row per person and domain. An address nobody
   *  confirmed is not evidence of who somebody works for. */
  findVerifiedDomainsByUserIds(input: {
    userIds: readonly string[];
  }): Promise<VerifiedUserDomain[]>;
  /** The identifier-backed address, or `keep_legacy` for legacy `User.email` holders. */
  resolveEmail(input: { userId: string }): Promise<IdentityEmailResolution>;
  /** Every proven address, or `keep_legacy` for legacy `User.email` holders. */
  verifiedEmailsOf(input: { userId: string }): Promise<VerifiedEmailsResolution>;
  /** Completes the session user's PKCE-bound, single-use email verification ceremony. */
  completeEmailVerification(input: {
    userId: string;
    identifierId: string;
    verificationId: string;
    token: string;
    codeVerifier: string;
  }): Promise<void>;
  /** Every live way into the account, with what the detach guard would say about losing each. */
  listAccountIdentifiers(input: { userId: string }): Promise<AccountIdentifier[]>;
  /** Attaches an address unverified and mails its confirmation link; 10 an hour per user. */
  addEmailIdentifier(input: {
    userId: string;
    email: string;
    codeChallenge: string;
  }): Promise<EmailIdentifierAdded>;
  /** A fresh confirmation ceremony for an unconfirmed address; 10 an hour per user. */
  resendIdentifierConfirmation(input: {
    userId: string;
    identifierId: string;
    codeChallenge: string;
  }): Promise<void>;
  /**
   * Mails the session's own address its PKCE confirmation ceremony, the identifier resolved from
   * the address, never the caller; refuses a confirmed address and one the account is not known by.
   */
  sendOwnAddressConfirmation(input: {
    userId: string;
    email: string;
    codeChallenge: string;
  }): Promise<EmailIdentifierAdded>;
  /** Gives up a way in, demoting a primary first; the detach guard decides. */
  removeIdentifier(input: { userId: string; identifierId: string }): Promise<void>;
  /**
   * After a proof adopted an unconfirmed account (ADR-220 decision 6): retires every live linked
   * way in but `keep`. Incomplete while one stays live (a stranding detach, an unobserved fold, a
   * removed account not projected yet); idempotent; a confirmed account is left alone.
   */
  retireWaysInAfterAdoption(input: RetireWaysInAfterAdoptionInput): Promise<AdoptionRetirement>;
  /** The adoption's last step, beside user's confirmation: verifies the proved address. */
  verifyProvedAddressAfterAdoption(input: VerifyProvedAddressInput): Promise<void>;
  /**
   * Moves a pre-3.17 Azure AD account onto the key better-auth 1.7 looks it up by, from the
   * Microsoft id token claims of a sign-in; throws where the move fails, so the sign-in stops.
   */
  moveLegacyMicrosoftAccountKey(input: {
    profile: Readonly<Record<string, unknown>>;
  }): Promise<void>;
  /**
   * What a session records at mint (D06): the live identifier of the way in that minted it, or
   * the id the callback's one native account derives before projection; never a guess.
   */
  claimsForMint(input: SessionClaimsMintInput): Promise<SessionClaims>;
  /** When each sign-in method last minted a session, read from the user's sessions. */
  getMethodsLastUsed(input: { userId: string }): Promise<MethodsLastUsed>;
  /** Whether an organization's single sign-on governs this person's own sign-in. */
  isSignInGovernedBySso(input: { userId: string }): Promise<boolean>;
  /** Where an address signs in; `breakGlass` asks for the rate-limited local door (ADR-117). */
  routeSignIn(
    input: Readonly<{ identifier: string | null; breakGlass: boolean }>,
  ): Promise<RoutingDecision>;
  /**
   * Which organization and provider kind turned a sign-in away (`access_denied`); with a known
   * address, records the refusal with the organization and answers whether it is out of seats.
   */
  classifyRefusedSignIn(input: RefusedSignInInput): Promise<RefusedSignInClassification>;
  /** Operations, not properties: a module boundary carries callable members only. */
  guards(): IdentityGuardsApi;
  mfaGuards(): MfaGuardsApi;
  reservations(): IdentityReservationsApi;
  identity(): IdentityLedgerApi;
  newbornSweep(): IdentityNewbornSweepApi;
  ceremonies(): IdentityCeremoniesApi;
  /** better-auth's whole `database:` entry: the identity storage adapter (ADR-116 §1). */
  createStorageAdapter(input: IdentityStorageAdapterInput): AdapterFactory<BetterAuthOptions>;
  joinRequestGuards(): JoinRequestGuardsApi;
  ssoConnections(): SsoConnectionApi;
  ssoConnectionGuards(): SsoConnectionGuardsApi;
  ssoAdmin(): SsoConnectionAdminApi;
  ssoConnectionHistory(): SsoConnectionHistoryApi;
  ssoConnectionReads(): SsoConnectionReadsApi;
  ssoIssuers(): SsoIssuerDirectoryApi;
  ssoDomainCeremony(): SsoDomainCeremonyApi;
  ssoDomainReproof(): SsoDomainReproofApi;
  ssoAssertion(): SsoAssertionApi;
  ssoArrival(): SsoArrivalApi;
  ssoTestArrival(): SsoTestArrivalApi;
  joinAdmissions(): JoinAdmissionsApi;
  joinRequests(): JoinRequestsApi;
  ssoActivity(): SsoAuthenticationActivityApi;
  ssoMigrationCallbacks(): SsoMigrationCallbackApi;
  ssoBreakGlass(): SsoBreakGlassApi;
  ssoSetup(): SsoSetupApi;
  ssoSetupCommands(): SsoSetupCommandsApi;
}

export const IdentityApi = moduleApi<IdentityApi>()("identity");

/** better-auth's own storage engine, built but not yet bound to options. */
export type BetterAuthLegacyEngine = (options: BetterAuthOptions) => DBAdapter;

/** What auth hands the identity storage adapter: its engine and one real Postgres transaction. */
export interface IdentityStorageAdapterInput {
  legacyEngine: BetterAuthLegacyEngine;
  postgresTransaction: <R>(
    work: (legacyEngine: BetterAuthLegacyEngine) => Promise<R>,
  ) => Promise<R>;
}
