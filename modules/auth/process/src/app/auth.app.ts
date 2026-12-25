import { randomBytes } from "node:crypto";

import { ApiKeyApi } from "@langwatch/api-key-contract";
import { AuditLogApi } from "@langwatch/audit-log-contract";
/**
 * Auth module application: browser sessions and signed-out door. One application
 * for one person; reaches all state through member dependencies, not ambient.
 */
import {
  AuthApi,
  assertAuthServerConfig,
  authBrowserConfig,
  authServerConfig,
  AuthUnavailableError,
  FrontDoorRateLimitedError,
  NoAddressToConfirmError,
  type AppPage,
  type AuthApi as AuthApiContract,
  type AuthServerConfig,
  type BlockedSignUp,
  type BlockedSignUpRefusal,
  type BrowserSessionInventoryEntry,
  type BrowserSessionResolution,
  type BrowserSessionsEnding,
  type BrowserSessionVerification,
  type CliAccessSession,
  type CliSessionTokens,
  type CliTokenRecordEntry,
  type LegacySsoAccessQuery,
  type ReleaseHeldAccountResult,
  type SaveSignInSecurityInput,
  type SaveSignInSecurityResult,
  type SessionImpersonation,
  type SessionImpersonationState,
  type SignInFacts,
  type SignInSecuritySettings,
  type VerifiedBrowserSession,
  type AuthUsageCount,
  type AddressConfirmation,
  type SignUpEnrollment,
  type SignUpVerificationRequest,
  type PriorSession,
  type PasskeyAssertionOptions,
  type PasskeyAssertionResponse,
  isEmailPasswordEnabled,
  type SocialProviderBases,
} from "@langwatch/auth-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import { SsoApi } from "@langwatch/enterprise-sso-contract";
import {
  configuredAuthProvider,
  isNamedProviderMounted,
  resolveSignInProviders,
  type SignInProviderConfiguration,
} from "@langwatch/enterprise-sso-contract/sign-in-providers";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  type AdoptionRetirement,
  type RetireWaysInAfterAdoptionInput,
  type VerifyProvedAddressInput,
  type EmailIdentifierAdded,
  IdentityApi,
  organizationConnectionsOf,
  type RoutingDecision,
  type SignedInWith,
  type SignInMethod,
  SignInMethodPolicyService,
  type SignInMethodPolicy,
  type SsoArrivalAdmission,
  type SsoArrivalApi,
} from "@langwatch/identity-contract";
import { isEmailUnconfigured, NotificationService } from "@langwatch/notification-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import type { FirstTouch } from "@langwatch/onboarding-contract";
import {
  OrganizationApi,
  type InviteLanding,
  type OrganizationUserRole,
  type SignUpCardDoor,
  type SignUpVerdict,
} from "@langwatch/organization-contract";
import type { FeatureSetup } from "@langwatch/process";
import { ProjectApi } from "@langwatch/project-contract";
import { sessionSecret, signInProviderSecrets } from "@langwatch/secrets";
import { nowInstant, type Instant } from "@langwatch/time";
import {
  UserApi,
  type ChangeOwnPasswordInput,
  type SetOwnFirstPasswordInput,
  type UnlinkUserAccountInput,
  type CreatedUser,
  type RegisterCredentialAccountInput,
  type UpdateUserEmailInput,
  type UserCaller,
  type UserLifecycleChangeInput,
  type UserProfile,
} from "@langwatch/user-contract";

import type { AuthChannels } from "../channels/auth.channels.ts";
import {
  BetterAuthAnnouncements,
  BetterAuthFederation,
  BetterAuthIdentityCeremonies,
  type BetterAuthAccountPin,
  type BetterAuthAccountRow,
} from "../channels/better-auth.channel.ts";
import type { SignUpPolicy } from "../channels/http/http.better-auth-hooks.channel.ts";
import {
  createBetterAuthTransport,
  type BetterAuthTransport,
  type SignInAttemptCounter,
} from "../channels/http/http.better-auth.channel.ts";
import { CredentialSessionGuard } from "../channels/http/http.credential-session-guard.channel.ts";
import { IdTokenIssuerRefusalChannel } from "../channels/http/http.id-token-issuer-refusal.channel.ts";
import { OAuthProfileEmailChannel } from "../channels/http/http.oauth-profile-email.channel.ts";
import {
  type PasskeySignUpEligibility,
  type SignUpVerification,
} from "../channels/http/http.passkey-sign-up.channel.ts";
import { SignInRouterShadow } from "../channels/http/http.sign-in-router-shadow.channel.ts";
import { type SignUpAddressConfirmation } from "../channels/http/http.sign-up-confirmation.channel.ts";
import type { PasswordResetMailChannel } from "../channels/password-reset-mail.channel.ts";
import {
  type SignUpChallengeChannel,
  turnstileSecretKey,
} from "../channels/sign-up-challenge.channel.ts";
import type { SignUpVerificationMailChannel } from "../channels/sign-up-verification-mail.channel.ts";
import {
  type AuthLifecycleDefinition,
  buildAuthLifecyclePipeline,
} from "../eventing/auth-lifecycle.pipeline.ts";
import type { CliDeviceApprovalFrame } from "../features/cli-device/services/cli-device-approval.service.ts";
import { CliDeviceDirectoryService } from "../features/cli-device/services/cli-device-directory.service.ts";
import {
  CliDeviceFlowService,
  type CliBrowserSession,
  type CliDeviceCodeLookup,
  type CliDeviceFlowAnswer,
  type CliDeviceFlowCollaborators,
} from "../features/cli-device/services/cli-device-flow.service.ts";
import { CliDeviceSessionService } from "../features/cli-device/services/cli-device-session.service.ts";
import { CliSignInNoticeService } from "../features/cli-device/services/cli-sign-in-notice.service.ts";
import type { AuthRateLimitRepository } from "../repositories/auth-rate-limit.repository.ts";
import type { AuthRepositories } from "../repositories/auth.repositories.ts";
import type { BlockedSignUpRepository } from "../repositories/blocked-sign-up.repository.ts";
import type { AuthSessionPoll } from "../rules/auth-session-poll.rules.ts";
import { mountedSocialMethodIds } from "../rules/mounted-social-methods.rules.ts";
import { queryCacheKeyDeriver } from "../rules/query-cache-key.rules.ts";
import { signInHintSealer } from "../rules/sign-in-hint.rules.ts";
import { keyedIdentifierHasher } from "../rules/sign-in-identifier-hash.rules.ts";
import { turnstileKeyCoverage } from "../rules/sign-up-challenge.rules.ts";
import { buildSignUpVerificationUrl } from "../rules/signup-verification-link.rules.ts";
import { resolveDialableIdentityProviderOrigins } from "../rules/trusted-origins.rules.ts";
import { AccountLifecycleService } from "../services/account-lifecycle.service.ts";
import { AddressConfirmationService } from "../services/address-confirmation.service.ts";
import type { CliAccessProject } from "../services/api-rest-credentials.service.ts";
import { AppPageOpenedService } from "../services/app-page-opened.service.ts";
import { AuthDoorService } from "../services/auth-door.service.ts";
import {
  AuthLifecycleNoticeService,
  type AuthLifecycleSenders,
} from "../services/auth-lifecycle-notice.service.ts";
import { AuthProviderService } from "../services/auth-provider.service.ts";
import { BlockedSignUpService } from "../services/blocked-sign-up.service.ts";
import { BrowserSessionService } from "../services/browser-session.service.ts";
import { CredentialRegistrationService } from "../services/credential-registration.service.ts";
import { CredentialSignInPolicyService } from "../services/credential-sign-in-policy.service.ts";
import { FederatedAccountReadsService } from "../services/federated-account-reads.service.ts";
import { HumanCheckService } from "../services/human-check.service.ts";
import { ImpersonationEndService } from "../services/impersonation-end.service.ts";
import {
  LegacySsoAccessService,
  type LegacySsoAccessConnections,
  type LegacySsoAccessMemberships,
} from "../services/legacy-sso-access.service.ts";
import { OfferedSocialMethodsService } from "../services/offered-social-methods.service.ts";
import {
  type CredentialAccounts,
  OwnPasswordService,
  type PasswordResetMarks,
} from "../services/own-password.service.ts";
import { OwnSignInMethodService } from "../services/own-sign-in-method.service.ts";
import { PasskeyAssertionService } from "../services/passkey-assertion.service.ts";
import { PriorSessionService } from "../services/prior-session.service.ts";
import { ProjectAuthTokenService } from "../services/project-auth-token.service.ts";
import {
  ProviderAccountLinkService,
  type ProviderAccountRow,
} from "../services/provider-account-link.service.ts";
import { SessionBoundService } from "../services/session-bound.service.ts";
import { SignInFactsService } from "../services/sign-in-facts.service.ts";
import {
  SignInLockoutService,
  type SignInLockoutEvidence,
} from "../services/sign-in-lockout.service.ts";
import {
  SignInSecuritySettingsService,
  type SignInSecurityMembers,
  type SignInSecurityReleaseEvidence,
} from "../services/sign-in-security-settings.service.ts";
import { SignUpEnrollmentService } from "../services/sign-up-enrollment.service.ts";
import {
  SignUpVerificationService,
  type SignUpVerificationDeps,
} from "../services/signup-verification.service.ts";
import type { SsoIssuerDirectory } from "../services/sso-registered-issuers.service.ts";
import { SsoRegisteredIssuersService } from "../services/sso-registered-issuers.service.ts";
import {
  TwoStepVerificationService,
  type TwoStepProtocol,
} from "../services/two-step-verification.service.ts";
import type { AuthRestFederatedLogout } from "../transport/auth.rest.ts";

const logger = createLogger("langwatch:auth");

/** The peers the app keeps past construction; identity decides where an address signs in. */
type AuthAppPeers = Readonly<{
  apiKeys: ApiKeyApi;
  featureFlags: FeatureFlagApi;
  identity: Pick<
    IdentityApi,
    "routeSignIn" | "sendOwnAddressConfirmation" | "resolveEmail" | "classifyRefusedSignIn"
  >;
  /** The sign-up policy, and the invitation an invite link lands on (organization's). */
  organizations: SignUpPolicy &
    Pick<OrganizationApi, "getInviteLanding" | "requestFreshInvite" | "countMembershipsForUser">;
  /** The account writes auth's lifecycle doors run before ending credentials. */
  users: Pick<
    UserApi,
    | "findById"
    | "updateEmail"
    | "deactivate"
    | "recordDeactivated"
    | "isOperator"
    | "hasPassword"
    | "registerCredentialAccount"
  >;
  /** Authz's standing record, which a deactivation updates before it returns (ADR-210). */
  standing: Pick<AuthzApi, "recordUserDeactivated">;
}>;

type AuthSetup = FeatureSetup<
  typeof AuthModule.dependencies,
  AuthServerConfig,
  AuthRepositories,
  AuthChannels
>;

export class AuthModule implements AuthApiContract {
  /**
   * Main's reset mail: the link lands on this deployment's own reset page. With
   * no public base URL there is no page to root it at, so it refuses by name: a
   * reset link nobody can open is worse than a refusal an operator can read.
   */
  static passwordResetSender(input: {
    mail: PasswordResetMailChannel;
    publicBaseUrl: string | undefined;
    processName: string;
  }): (reset: { email: string; token: string }) => Promise<void> {
    const { mail, publicBaseUrl, processName } = input;
    if (!publicBaseUrl) {
      const capability = "public base URL to root a password-reset link at";

      return () => Promise.reject(new AuthUnavailableError({ capability, processName }));
    }

    return ({ email, token }) =>
      mail.sendResetLink({
        email,
        resetUrl: `${publicBaseUrl}/auth/reset-password?token=${encodeURIComponent(token)}`,
      });
  }

  static readonly contract = AuthApi;
  static readonly dependencies = {
    users: UserApi,
    /** The credential ledger the legacy `X-Auth-Token` check resolves through. */
    apiKeys: ApiKeyApi,
    /** This deployment's flag store. */
    featureFlags: FeatureFlagApi,
    /** Whose connections decide what a federated sign-in arrives into. */
    identity: IdentityApi,
    /** Who the members of an organization are, when a cutover asks auth what
     *  the retiring connection still holds open for them. */
    organizations: OrganizationApi,
    /** Where a lock-out is appended so an auditor can still read it (GAC-09). */
    auditLog: AuditLogApi,
    /** Whether an organization's plan carries the sign-in security rules. */
    entitlements: EntitlementApi,
    /** Whether this installation names a way to send email, before a confirmation is offered. */
    notifications: NotificationService,
    /** The sign-in providers, shaped for Better Auth, and the ADR-027 SSO gate. */
    sso: SsoApi,
    /** Whether a CLI person may bind a session to a project (`project:view`). */
    authz: AuthzApi,
    /** The live project a CLI device grant binds a session to. */
    projects: ProjectApi,
  };
  static readonly config = authServerConfig;
  static readonly publicConfig = authBrowserConfig.project;
  /** The browser-session key. Only the identity built from it ever escapes (ADR-132). */
  static readonly secrets = {
    session: sessionSecret,
    ...signInProviderSecrets,
    /** Cloudflare Turnstile's private key: with TURNSTILE_SITE_KEY, sign-up's human check. */
    turnstileSecretKey,
  } as const;

  readonly #sessions: BrowserSessionService;
  /** The `/api/auth` door: Better Auth's handshake, the session poll and sign-out. */
  readonly #door: AuthDoorService;
  /** The legacy `X-Auth-Token` check. */
  readonly #projectTokens: ProjectAuthTokenService;
  readonly #cliSessions: CliDeviceSessionService;
  readonly #cliDeviceFlow: CliDeviceFlowService;
  readonly #signUp: SignUpVerificationService | null;
  /** Names this process in every refusal below: its role, where the container installed it. */
  readonly #processName: string;
  /** The counters the token check and the sign-in door meter through. */
  readonly #rateLimits: AuthRateLimitRepository;
  readonly #dependencies: AuthAppPeers;
  /** The `Account` rows a retiring connection is judged over — auth's own,
   *  swept for a peer that owns none of them (ADR-129). */
  readonly #legacySsoAccess: LegacySsoAccessService;
  /** The provider side of the same rows: which ways in somebody holds. */
  readonly #federatedAccounts: FederatedAccountReadsService;
  /** The administrator's side of the two sign-in security rules. */
  readonly #signInSecurity: SignInSecuritySettingsService;
  /** A confirmed link proposal's provider account, written through Better Auth. */
  readonly #providerAccountLinks: ProviderAccountLinkService;
  /** The methods a proven sign-up address may enrol. */
  readonly #signUpEnrollment: SignUpEnrollmentService;
  /** Whether the caller's own address is confirmed. */
  readonly #addressConfirmation: AddressConfirmationService;
  /** Why a signed-out visitor is here, off their own cookie. */
  readonly #priorSessions: PriorSessionService;
  /** The session factors two-step verification reads, and turning it off. */
  readonly #twoStep: TwoStepVerificationService;
  /** Where a session and a domain auto-join are recorded as auth's events. */
  readonly #lifecycle: AuthLifecycleNoticeService;
  readonly #appPageOpened: AppPageOpenedService;
  /** The account writes that end credentials: deactivation and an address change. */
  readonly #accounts: AccountLifecycleService;
  readonly #ownPasswords: OwnPasswordService;
  readonly #ownSignInMethods: OwnSignInMethodService;
  readonly #registrations: CredentialRegistrationService;
  /** This deployment's sign-in mode, set once the provider secrets resolve. */
  #authProviders: AuthProviderService | null = null;
  /** Auth's own sign-up refusals, kept by `blockId` and recorded as `sign_up_blocked`. */
  readonly #blockedSignUps: BlockedSignUpService;
  /**
   * Composes the deployment's ONE Better Auth instance on first use (it asks
   * the SSO peer, which construction may not), or nothing where it named no
   * browser-session identity. Every caller shares {@link AuthModule.#betterAuth}.
   */
  #composeBetterAuth: (() => Promise<BetterAuthTransport>) | null = null;
  /** Shared by the Better Auth logger and the door, per request. */
  #idTokenIssuerRefusals = IdTokenIssuerRefusalChannel.create();
  /** Shared by the providers' profile mapping and the door, per request. */
  #oauthProfileEmails = OAuthProfileEmailChannel.create();
  #betterAuth: Promise<BetterAuthTransport> | null = null;
  /** The identity {@link AuthModule.create} resolved, held for {@link baseUrl}. */
  #browserSession: BetterAuthDeploymentIdentity | undefined;
  /** Refuses until {@link AuthModule.create} resolves the session secret it is derived from. */
  #deriveQueryCacheKey = queryCacheKeyDeriver({ secret: undefined });
  /** Seals the sign-in hint cookie; sealed under the session secret once it resolves. */
  #signInHints = signInHintSealer({ secret: undefined });

  readonly #selfHosted: boolean;

  /** Read by the API door: who a held account is told to ask. */
  isSelfHosted(): boolean {
    return this.#selfHosted;
  }

  /** This deployment's answer to {@link AuthModule.offersPasskeys}. */
  #offersPasskeys = false;

  offersPasskeys(): boolean {
    return this.#offersPasskeys;
  }

  /** This deployment's answer to {@link AuthModule.offersTwoStepVerification}. */
  #offersTwoStepVerification = false;

  offersTwoStepVerification(): boolean {
    return this.#offersTwoStepVerification;
  }

  /** This deployment's answer to {@link AuthModule.offersSignUpChallenge}. */
  #offersSignUpChallenge = false;

  offersSignUpChallenge(): boolean {
    return this.#offersSignUpChallenge;
  }

  readonly #humanCheck: HumanCheckService;

  assertHumanCheckPassed(input: {
    token: string | undefined;
    callerAddress: string | null;
    purpose: "invite_acceptance" | "invite_sending";
  }): Promise<void> {
    return this.#humanCheck.assertPassed({
      token: input.token,
      remoteIp: input.callerAddress ?? undefined,
      purpose: input.purpose,
    });
  }

  getSignedInWith(input: { userId: string; sessionId: string }): Promise<SignedInWith> {
    return this.#sessions.getSignedInWith(input);
  }

  /** This deployment's answer to {@link AuthModule.issuesOwnPasswords} (D09). */
  #issuesOwnPasswords = false;

  issuesOwnPasswords(): boolean {
    return this.#issuesOwnPasswords;
  }

  /** The social providers this deployment mounted, by the id the rail dials; set at boot. */
  #mountedSocialMethodIds: readonly string[] = [];

  /** This deployment's answer to {@link AuthModule.findDialableIdentityProviderOrigins}. */
  #dialableIdentityProviderOrigins: string[] = [];

  findDialableIdentityProviderOrigins(): string[] {
    return [...this.#dialableIdentityProviderOrigins];
  }

  findMountedSocialMethodIds(): string[] {
    return [...this.#mountedSocialMethodIds];
  }

  /** Mounted social methods less any held back by a release flag; none before boot. */
  #offeredSocialMethods: OfferedSocialMethodsService | null = null;

  findOfferedSocialMethodIds(): Promise<string[]> {
    return this.#offeredSocialMethods?.find() ?? Promise.resolve([]);
  }

  findHeldBackSocialMethodIds(): Promise<string[]> {
    return this.#offeredSocialMethods?.findHeldBack() ?? Promise.resolve([]);
  }

  getImpersonation(input: { sessionId: string }): Promise<SessionImpersonationState> {
    return this.#sessions.getImpersonation(input);
  }

  /** A lapsed window the session still carries is audited as expired before the new one opens. */
  startImpersonation(
    input: SessionImpersonation & { sessionId: string; reason: string },
  ): Promise<void> {
    if (!this.#impersonationEnd) return this.#sessions.startImpersonation(input);
    return this.#impersonationEnd.start(input);
  }

  /** Audits the window's end for each organization that saw its start, then clears it. */
  stopImpersonation(input: { sessionId: string }): Promise<void> {
    if (!this.#impersonationEnd) return this.#sessions.stopImpersonation(input);
    return this.#impersonationEnd.stop(input);
  }

  /** Set by {@link AuthModule.create}; the scheduled sweep calls it in the worker. */
  #impersonationEnd: ImpersonationEndService | null = null;

  /** Audits and clears every impersonation whose window passed without a stop; idempotent. */
  async expireLapsedImpersonations(): Promise<{ expired: number }> {
    if (!this.#impersonationEnd) return { expired: 0 };
    return { expired: await this.#impersonationEnd.sweep() };
  }

  /** Set by {@link AuthModule.create} over auth's own passkey rows. */
  #passkeyAssertions: PasskeyAssertionService | null = null;

  private passkeyAssertions(): PasskeyAssertionService {
    if (!this.#passkeyAssertions) {
      throw new AuthUnavailableError({ capability: "passkeys", processName: this.#processName });
    }
    return this.#passkeyAssertions;
  }

  hasPasskey(input: { userId: string }): Promise<boolean> {
    return this.passkeyAssertions().hasPasskey(input);
  }

  /** Set by {@link AuthModule.create}, once the session secret that keys the lock table is read. */
  #signInFacts: SignInFactsService | null = null;

  findSignInFacts(input: Readonly<{ email: string }>): Promise<SignInFacts[]> {
    if (!this.#signInFacts) {
      throw new AuthUnavailableError({
        capability: "sign_in_facts",
        processName: this.#processName,
      });
    }
    return this.#signInFacts.findByEmail(input);
  }

  passkeyAssertionOptions(input: {
    userId: string;
    challenge: string;
  }): Promise<PasskeyAssertionOptions> {
    return this.passkeyAssertions().options(input);
  }

  verifyPasskeyAssertion(input: {
    userId: string;
    challenge: string;
    response: PasskeyAssertionResponse;
  }): Promise<{ credentialId: string }> {
    return this.passkeyAssertions().verify(input);
  }

  private constructor({
    sessions,
    cliSessions,
    cliDeviceFlow,
    signUp,
    processName,
    rateLimits,
    dependencies,
    legacySsoAccess,
    federatedAccounts,
    signInSecurity,
    connectionIssuers,
    signUpEnrollment,
    resolveDefaultMethods,
    addressConfirmation,
    priorSessions,
    twoStep,
    passwordResetMarks,
    operatorAddressesFixed,
    selfHosted,
    humanCheck,
    blockedSignUps,
  }: {
    sessions: BrowserSessionService;
    cliSessions: CliDeviceSessionService;
    cliDeviceFlow: Omit<CliDeviceFlowCollaborators, "session" | "selfHosted">;
    signUp: SignUpVerificationService | null;
    processName: string;
    rateLimits: AuthRateLimitRepository;
    dependencies: AuthAppPeers;
    legacySsoAccess: LegacySsoAccessService;
    federatedAccounts: FederatedAccountReadsService;
    signInSecurity: SignInSecuritySettingsService;
    connectionIssuers: Pick<SsoIssuerDirectory, "findIssuersForConnection">;
    signUpEnrollment: SignUpEnrollmentService;
    resolveDefaultMethods: () => Promise<readonly SignInMethod[]>;
    addressConfirmation: AddressConfirmationService;
    priorSessions: PriorSessionService;
    twoStep: TwoStepVerificationService;
    passwordResetMarks: PasswordResetMarks;
    /** The hosted service keeps operating to staff, so an operator's address is fixed there. */
    operatorAddressesFixed: boolean;
    /** Whether this is a customer's own install rather than the hosted service. */
    selfHosted: boolean;
    /** The Turnstile check before a social or OAuth sign-in starts; null without both keys. */
    humanCheck: SignUpChallengeChannel | null;
    /** Refused sign-ups' addresses by `blockId`, kept 24 hours (ADR-228). */
    blockedSignUps: BlockedSignUpRepository;
  }) {
    this.#sessions = sessions;
    this.#cliSessions = cliSessions;
    this.#selfHosted = selfHosted;
    this.#cliDeviceFlow = CliDeviceFlowService.create({
      collaborators: {
        ...cliDeviceFlow,
        selfHosted,
        session: (headers) => this.#cliBrowserSession(headers),
      },
    });
    this.#signUp = signUp;
    this.#processName = processName;
    this.#rateLimits = rateLimits;
    this.#dependencies = dependencies;
    this.#legacySsoAccess = legacySsoAccess;
    this.#federatedAccounts = federatedAccounts;
    this.#signInSecurity = signInSecurity;
    this.#signUpEnrollment = signUpEnrollment;
    this.#addressConfirmation = addressConfirmation;
    this.#priorSessions = priorSessions;
    this.#twoStep = twoStep;
    this.#lifecycle = AuthLifecycleNoticeService.create({
      reportError: (error) =>
        logger.error({ error }, "a sign-in milestone was not recorded for nurturing"),
    });
    this.#blockedSignUps = BlockedSignUpService.create({
      blockedSignUps,
      recordFact: (fact) => this.#lifecycle.signUpBlocked(fact),
      logger,
    });
    this.#appPageOpened = AppPageOpenedService.create({
      organizations: dependencies.organizations,
      lifecycle: this.#lifecycle,
      reportError: (error) => logger.error({ error }, "a page open was not recorded for nurturing"),
    });
    this.#accounts = AccountLifecycleService.create({
      users: dependencies.users,
      standing: dependencies.standing,
      operatorAddressesFixed,
      credentials: {
        revokeAllBrowserSessions: (input) => this.revokeAllBrowserSessions(input),
        revokeCliTokens: (input) => this.revokeCliTokens(input),
      },
    });
    const credentialAccounts = betterAuthCredentialAccounts(() => this.betterAuth());
    this.#ownPasswords = OwnPasswordService.create({
      users: dependencies.users,
      credentials: credentialAccounts,
      auth: this,
      issuesOwnPasswords: () => this.#issuesOwnPasswords,
      passwordResetMarks,
    });
    this.#ownSignInMethods = OwnSignInMethodService.create({
      credentials: credentialAccounts,
      identity: dependencies.identity,
    });
    this.#registrations = CredentialRegistrationService.create({
      users: dependencies.users,
      organizations: dependencies.organizations,
      auth: this,
      issuesOwnPasswords: () => this.#issuesOwnPasswords,
      resolveDefaultMethods,
      addressProofHolds: async (proof) =>
        (await this.requireSignUp().validateAddressProof(proof)) ||
        this.requireSignUp().validateUnconfirmedAddressProof(proof),
    });
    this.#providerAccountLinks = ProviderAccountLinkService.create({
      issuers: connectionIssuers,
      accounts: { createAccount: (row) => this.#createProviderAccount(row) },
    });
    this.#projectTokens = ProjectAuthTokenService.create({
      apiKeys: dependencies.apiKeys,
      rateLimiter: rateLimits,
    });
    this.#door = AuthDoorService.create({
      betterAuth: () => this.betterAuth(),
      baseUrl: () => this.baseUrl(),
      verifyBrowserSession: (input) => this.verifyBrowserSession(input),
      resolveBrowserSession: (input) =>
        this.#sessions.resolveBrowserSession({ ...input, fresh: true }),
      revokeBrowserSession: (input) => this.revokeBrowserSession(input),
      idTokenIssuerRefusals: this.#idTokenIssuerRefusals,
      connectionIssuers,
      oauthProfileEmails: this.#oauthProfileEmails,
      governingConnections: {
        findGoverningConnections: async ({ email }) =>
          organizationConnectionsOf(
            await dependencies.identity.routeSignIn({ identifier: email, breakGlass: false }),
          ),
      },
      deriveQueryCacheKey: (input) => this.#deriveQueryCacheKey(input),
      now: nowInstant,
      signInHints: () => this.#signInHints,
      refusedSignIns: dependencies.identity,
      newReferenceId: () => randomBytes(16).toString("hex"),
      humanCheck,
    });
    this.#humanCheck = HumanCheckService.create({ challenge: humanCheck });
  }

  static async create(setup: AuthSetup): Promise<AuthModule> {
    const { repositories, channels, dependencies, config } = setup;
    const processName = setup.role ?? "this process";
    const now = nowInstant;
    const accountRows = repositories.betterAuthHooks;
    const checkSignUp = composedCheckSignUp(dependencies);

    const sessions = BrowserSessionService.create({
      sessions: repositories.sessions,
      cache: repositories.sessionCache,
      identityEmails: dependencies.identity,
      users: dependencies.users,
      sessionBound: SessionBoundService.create({
        organizations: dependencies.organizations,
        activity: repositories.sessions,
        now,
      }),
      operators: dependencies.authz,
      docsKeys: dependencies.apiKeys,
      now,
    });

    const cliSessions = CliDeviceSessionService.create({
      refreshTokenTtlSeconds: config.cliRefreshTokenTtlSeconds,
      store: repositories.cliSessions,
      settlements: channels.cliSettlements,
      rotations: repositories.cliRotations,
    });

    const cliDeviceDirectory = CliDeviceDirectoryService.create({
      people: repositories.directory,
      users: dependencies.users,
      organizations: dependencies.organizations,
      projects: dependencies.projects,
    });

    /** The deployment's default sign-in methods, asked by enrollment and by the register door. */
    const resolveDefaultMethods = async () => {
      const policy = await SignInMethodPolicyService.create({
        resolveAuthProvider: () => app.resolveAuthProvider(),
        federationLicensed: () => dependencies.sso.platformAllowed(),
        offersPasskeys: () => config.passkeysEnabled,
        issuesOwnPasswords: () => config.localPasswords,
        selfHosted: () => !config.isSaas,
        offeredSocialMethodIds: () => app.findOfferedSocialMethodIds(),
        heldBackSocialMethodIds: () => app.findHeldBackSocialMethodIds(),
      }).resolvePolicy();
      return policy.defaultMethods;
    };

    const cliSignInNotices = CliSignInNoticeService.create({
      mail: channels.cliSignInNoticeMail,
      publicBaseUrl: () => config.publicBaseUrl,
      reportError: (error) => logger.error({ error }, "a device sign-in notice was not sent"),
    });
    const app = new AuthModule({
      passwordResetMarks: accountRows,
      operatorAddressesFixed: config.isSaas && config.nodeEnvironment !== "development",
      selfHosted: !config.isSaas,
      humanCheck: channels.signUpChallenge,
      blockedSignUps: repositories.blockedSignUps,
      sessions,
      cliSessions,
      cliDeviceFlow: {
        sessions: () => cliSessions,
        directory: () => cliDeviceDirectory,
        apiKeys: () => dependencies.apiKeys,
        ensurePersonalWorkspace: (input) =>
          dependencies.organizations.ensurePersonalWorkspace(input),
        canViewProject: ({ userId, projectId }) =>
          dependencies.authz.hasProjectPermission({
            userId,
            projectId,
            permission: "project:view",
          }),
        featureFlags: () => dependencies.featureFlags,
        publicBaseUrl: () => config.publicBaseUrl,
        noticeSignIn: (notice) => cliSignInNotices.notice(notice),
        audit: async ({ organizationId, userId, action, details, apiKeyId }) => {
          await dependencies.auditLog.record({
            userId,
            organizationId,
            action,
            ...(apiKeyId ? { targetKind: "api_key", targetId: apiKeyId } : {}),
            metadata: { ...details },
          });
        },
      },
      signUp: buildSignUpVerification({
        publicBaseUrl: config.publicBaseUrl,
        mail: channels.signUpVerificationMail,
        repositories,
        now,
        users: dependencies.users,
        route: (input) => dependencies.identity.routeSignIn(input),
        checkSignUp,
        isWithinBudget: (input) => app.isWithinBudget(input),
        revokeAllBrowserSessions: (input) => app.revokeAllBrowserSessions(input),
        isEmailUnconfigured: async () =>
          isEmailUnconfigured({ mail: await dependencies.notifications.getMailDelivery() }),
        challenge: channels.signUpChallenge,
        recordRefusal: (input) => app.recordBlockedSignUp(input),
      }),
      processName,
      rateLimits: repositories.rateLimits,
      dependencies: {
        apiKeys: dependencies.apiKeys,
        featureFlags: dependencies.featureFlags,
        identity: dependencies.identity,
        organizations: {
          checkSignUp,
          recordSignUpRefusal: (input) => dependencies.organizations.recordSignUpRefusal(input),
          screenSignUp: (input) => dependencies.organizations.screenSignUp(input),
          linkSignUpScreening: (input) => dependencies.organizations.linkSignUpScreening(input),
          linkSignUpAccount: (input) => dependencies.organizations.linkSignUpAccount(input),
          getInviteLanding: (input) => dependencies.organizations.getInviteLanding(input),
          requestFreshInvite: (input) => dependencies.organizations.requestFreshInvite(input),
          countMembershipsForUser: (input) =>
            dependencies.organizations.countMembershipsForUser(input),
        },
        users: dependencies.users,
        standing: dependencies.authz,
      },
      legacySsoAccess: LegacySsoAccessService.create({
        accounts: accountRows,
        memberships: legacyAccessMemberships(dependencies.organizations),
        connections: legacyAccessConnections(dependencies.identity),
      }),
      federatedAccounts: FederatedAccountReadsService.create({
        accounts: accountRows,
        organizations: dependencies.organizations,
      }),
      signInSecurity: SignInSecuritySettingsService.create({
        organizations: dependencies.organizations,
        locks: repositories.signInLocks,
        members: signInSecurityMembers(dependencies.organizations),
        entitlements: dependencies.entitlements,
        evidence: auditedReleaseEvidence(dependencies.auditLog),
        sessions,
      }),
      connectionIssuers: {
        findIssuersForConnection: (args) =>
          dependencies.identity.ssoIssuers().findIssuersForConnection(args),
      },
      signUpEnrollment: SignUpEnrollmentService.create({
        validateAddressProof: (input) => app.requireSignUp().validateAddressProof(input),
        validateUnconfirmedAddressProof: (input) =>
          app.requireSignUp().validateUnconfirmedAddressProof(input),
        route: (input) => app.route(input),
        addressIsTaken: async ({ email }) =>
          (await dependencies.users.findByEmail({ email })) !== null,
        resolveDefaultMethods,
        passwordIsAllowed: async () =>
          (await app.resolveAuthProvider()) === "email" || config.localPasswords,
        checkSignUp,
      }),
      resolveDefaultMethods,
      addressConfirmation: AddressConfirmationService.create({
        isConfirmed: async ({ email }) =>
          (await dependencies.users.findByEmail({ email }))?.emailVerified === true,
        hasMailDelivery: async () =>
          (await dependencies.notifications.getMailDelivery()).provider !== undefined,
      }),
      priorSessions: PriorSessionService.create({
        sessions: repositories.sessions,
        findEmail: async ({ userId }) =>
          (await dependencies.users.findById({ id: userId }))?.email ?? null,
        now,
      }),
      twoStep: TwoStepVerificationService.create({
        sessions: repositories.sessions,
        protocol: betterAuthTwoStepProtocol(() => app.betterAuth()),
        now,
      }),
    });

    const turnstileKeys = await setup.secrets.into(turnstileSecretKey, (secretKey) =>
      turnstileKeyCoverage({ siteKey: config.turnstileSiteKey, secretKey }),
    );
    if (turnstileKeys.coverage === "one") {
      logger.warn(
        { module: "auth", missingTurnstileKey: turnstileKeys.missing },
        `Only one Turnstile key is set and ${turnstileKeys.missing} is missing: sign-up asks for no challenge. Set both, or neither`,
      );
    }
    app.#offersSignUpChallenge = channels.signUpChallenge !== null;
    app.#offersPasskeys = config.passkeysEnabled;
    app.#passkeyAssertions = PasskeyAssertionService.create({
      passkeys: repositories.passkeys,
      relyingParty: () =>
        PasskeyAssertionService.relyingPartyFor({
          sessionUrl: config.sessionUrl,
          publicBaseUrl: config.publicBaseUrl,
        }),
    });
    app.#impersonationEnd = ImpersonationEndService.create({
      sessions: repositories.sessions,
      memberships: dependencies.organizations,
      auditLog: dependencies.auditLog,
      now,
    });
    app.#offersTwoStepVerification = config.mfaEnrollmentOpen;
    app.#issuesOwnPasswords = config.localPasswords;
    app.#dialableIdentityProviderOrigins = resolveDialableIdentityProviderOrigins({
      trustedIdpOrigins: config.trustedIdpOrigins,
      idpSimulatorUrl: config.idpSimulatorUrl,
      isProduction: config.nodeEnvironment === "production",
    });

    const signInProviders = await resolveSignInProviders({
      config: config.signInProviders,
      into: setup.secrets.into,
      baseUrl: config.sessionUrl ?? "",
    });
    app.#mountedSocialMethodIds = mountedSocialMethodIds({ configuration: signInProviders });
    const offeredSocialMethods = OfferedSocialMethodsService.create({
      mounted: () => app.#mountedSocialMethodIds,
      featureFlags: dependencies.featureFlags,
    });
    app.#offeredSocialMethods = offeredSocialMethods;
    app.#authProviders = AuthProviderService.create({
      configuredProvider: configuredAuthProvider(config.signInProviders).provider,
      providerMounted: isNamedProviderMounted(signInProviders),
      platformSsoAllowed: () => dependencies.sso.platformAllowed(),
    });

    return setup.secrets.into(AuthModule.secrets.session, (sessionSecret) => {
      assertAuthServerConfig(config, sessionSecret);

      const identity: BetterAuthDeploymentIdentity | undefined =
        config.sessionUrl && sessionSecret
          ? {
              secret: sessionSecret,
              baseUrl: config.sessionUrl,
              publicBaseUrl: config.publicBaseUrl,
              mfaEnrollmentOpen: config.mfaEnrollmentOpen,
              passkeysEnabled: config.passkeysEnabled,
              passkeyHandleSecret: config.passkeyHandleSecret ?? sessionSecret,
            }
          : undefined;
      app.#browserSession = identity;
      app.#signInFacts = SignInFactsService.create({
        users: dependencies.users,
        passkeys: repositories.passkeys,
        locks: repositories.signInLocks,
        hashIdentifier: sessionSecret ? keyedIdentifierHasher(sessionSecret) : null,
        now,
      });
      app.#deriveQueryCacheKey = queryCacheKeyDeriver({ secret: sessionSecret });
      app.#signInHints = signInHintSealer({ secret: sessionSecret });

      if (identity) {
        app.#composeBetterAuth = () =>
          buildBetterAuth({
            identity,
            idTokenIssuerRefusals: app.#idTokenIssuerRefusals,
            oauthProfileEmails: app.#oauthProfileEmails,
            lifecycle: app.#lifecycle,
            signInLockout: SignInLockoutService.create({
              locks: repositories.signInLocks,
              organizations: dependencies.organizations,
              directory: {
                findUserIdFor: async ({ identifier }) =>
                  (await dependencies.users.findByEmail({ email: identifier }))?.id ?? null,
              },
              evidence: auditedLockoutEvidence(dependencies.auditLog),
              hashIdentifier: keyedIdentifierHasher(sessionSecret),
              now,
            }),
            // Sign-up is the module's own availability: no public base URL refuses by name.
            signUpProofs: {
              completeVerification: async (input) =>
                app.requireSignUp().completeVerification(input),
              validateAddressProof: async (input) =>
                app.requireSignUp().validateAddressProof(input),
              claimAddressProof: async (input) => app.requireSignUp().claimAddressProof(input),
            },
            passkeySignUpEligibility: app.#signUpEnrollment,
            offeredSocialMethods,
            repositories,
            sharedStorage: repositories.sessionCache !== null,
            auth: app,
            organizations: dependencies.organizations,
            signUpPolicy: {
              checkSignUp,
              recordSignUpRefusal: (input) => dependencies.organizations.recordSignUpRefusal(input),
              screenSignUp: (input) => dependencies.organizations.screenSignUp(input),
              linkSignUpScreening: (input) => dependencies.organizations.linkSignUpScreening(input),
              linkSignUpAccount: (input) => dependencies.organizations.linkSignUpAccount(input),
            },
            sendResetPassword: AuthModule.passwordResetSender({
              mail: channels.passwordResetMail,
              publicBaseUrl: config.publicBaseUrl,
              processName,
            }),
            users: dependencies.users,
            identityApi: dependencies.identity,
            signInRouting: (input) => dependencies.identity.routeSignIn(input),
            authProvider: configuredAuthProvider(config.signInProviders).provider,
            signInProviders,
            sso: dependencies.sso,
            isSaas: config.isSaas,
            localPasswords: config.localPasswords,
            trustedIdpOrigins: config.trustedIdpOrigins,
            idpSimulatorUrl: config.idpSimulatorUrl,
            socialProviderBases: config.socialProviderBases,
            isProduction: config.nodeEnvironment === "production",
            logger,
          });
      } else {
        logger.info(
          { module: "auth" },
          "This process named no browser-session identity (NEXTAUTH_SECRET and NEXTAUTH_URL), so it composes no Better Auth instance: every browser caller reads as signed out and the sign-in door refuses",
        );
      }

      return app;
    });
  }

  lifecyclePipeline(): AuthLifecycleDefinition {
    return buildAuthLifecyclePipeline({
      sessions: { revokeAllBrowserSessions: (input) => this.revokeAllBrowserSessions(input) },
    });
  }

  connectLifecycle(senders: AuthLifecycleSenders): void {
    this.#lifecycle.connect(senders);
  }

  retireLegacySsoAccess(
    input: LegacySsoAccessQuery,
  ): Promise<{ retired: number; remaining: number }> {
    return this.#legacySsoAccess.retire(input);
  }

  countLegacySsoAccess(input: LegacySsoAccessQuery): Promise<number> {
    return this.#legacySsoAccess.count(input);
  }

  getSignInSecuritySettings(input: { organizationId: string }): Promise<SignInSecuritySettings> {
    return this.#signInSecurity.get(input);
  }

  saveSignInSecuritySettings(input: SaveSignInSecurityInput): Promise<SaveSignInSecurityResult> {
    return this.#signInSecurity.save(input);
  }

  releaseHeldAccount(input: {
    organizationId: string;
    userId: string;
    actorUserId: string;
  }): Promise<ReleaseHeldAccountResult> {
    return this.#signInSecurity.release(input);
  }

  findFederatedAccountProviders(input: { userId: string }): Promise<string[]> {
    return this.#federatedAccounts.findProvidersForUser(input);
  }

  getSsoSetupStatus(input: {
    userId: string;
    email: string;
  }): Promise<{ pendingSsoSetup: boolean }> {
    return this.#federatedAccounts.getSsoSetupStatus(input);
  }

  /** The deployment's ONE Better Auth instance, or the refusal that names why there is none. */
  async betterAuth(): Promise<BetterAuthTransport> {
    const compose = this.#composeBetterAuth;
    if (!compose) {
      throw new AuthUnavailableError({
        capability:
          "browser-session identity (NEXTAUTH_SECRET and NEXTAUTH_URL), so it composes no sign-in door",
        processName: this.#processName,
      });
    }

    this.#betterAuth ??= compose().catch((error: unknown) => {
      this.#betterAuth = null;
      throw error;
    });
    return this.#betterAuth;
  }

  /**
   * Whether Better Auth accepts the session token these headers carry.
   * Answers "nobody" rather than refusing when this process composed no
   * instance — an unconfigured deployment has anonymous callers, not failing ones.
   */
  async verifyBrowserSession(input: { headers: Headers }): Promise<BrowserSessionVerification> {
    if (!this.#composeBetterAuth) return { kind: "anonymous" };

    const verified = (await (
      await this.betterAuth()
    ).api.getSession({
      headers: input.headers,
    })) as VerifiedBrowserSession | null;

    return verified === null ? { kind: "anonymous" } : { kind: "verified", verified };
  }

  getSessionByCookie(input: { cookie: string | undefined }): Promise<AuthSessionPoll> {
    return this.#door.getSessionByCookie(input);
  }

  revokeSessionFromCookies(input: { cookie: string | undefined }): Promise<void> {
    return this.#door.revokeSessionFromCookies(input);
  }

  betterAuthHandshake(request: Request): Promise<Response> {
    return this.#door.betterAuthHandshake(request);
  }

  validateProjectAuthToken(input: {
    token: string | undefined;
    callerAddress: string | null;
  }): Promise<{ projectSlug: string }> {
    return this.#projectTokens.validateProjectAuthToken(input);
  }

  /** The origin every state-changing auth request is checked against. An
   * operation rather than a getter: the feature-API proxy the sign-in door
   * reads this through serves operations only. */
  baseUrl(): string {
    return this.#browserSession?.baseUrl ?? "";
  }

  /**
   * Where a GET logout lands. Local: ending the identity provider's own session
   * needs its end-session endpoint, and this module reads none.
   */
  readonly federatedLogout: AuthRestFederatedLogout = () => Promise.resolve(null);

  resolveBrowserSession(input: {
    verified: VerifiedBrowserSession;
    background?: boolean;
  }): Promise<BrowserSessionResolution> {
    return this.#sessions.resolveBrowserSession(input);
  }

  getCliAccessSession(input: {
    authorization: string;
  }): Promise<CliAccessSession & Readonly<{ tokenKey: string }>> {
    return this.#cliDeviceFlow.getAccessSession(input);
  }

  /** The API door's reader for a project-bound bearer; auth's own, not an `AuthApi` operation. */
  getCliAccessProject(input: { authorization: string }): Promise<CliAccessProject> {
    return this.#cliDeviceFlow.getAccessProject(input);
  }

  startCliDeviceCode(input: {
    raw: string;
    requester: Readonly<{ address: string | null; country: string | null }>;
  }): Promise<CliDeviceFlowAnswer> {
    return this.#cliDeviceFlow.startDeviceCode(input);
  }

  exchangeCliDeviceCode(input: { raw: string }): Promise<CliDeviceFlowAnswer> {
    return this.#cliDeviceFlow.exchangeDeviceCode(input);
  }

  refreshCliDeviceSession(input: { raw: string }): Promise<CliDeviceFlowAnswer> {
    return this.#cliDeviceFlow.refreshSession(input);
  }

  lookupCliDeviceCode(input: CliDeviceCodeLookup): Promise<CliDeviceFlowAnswer> {
    return this.#cliDeviceFlow.lookupDeviceCode(input);
  }

  approveCliDeviceCode(input: { raw: string; headers: Headers }): Promise<CliDeviceFlowAnswer> {
    return this.#cliDeviceFlow.approveDeviceCode(input);
  }

  denyCliDeviceCode(input: { raw: string; headers: Headers }): Promise<CliDeviceFlowAnswer> {
    return this.#cliDeviceFlow.denyDeviceCode(input);
  }

  endCliDeviceSession(input: { raw: string }): Promise<CliDeviceFlowAnswer> {
    return this.#cliDeviceFlow.endSession(input);
  }

  watchCliDeviceApproval(input: {
    deviceCode: string;
    signal: AbortSignal | undefined;
  }): Promise<AsyncIterable<CliDeviceApprovalFrame>> {
    return this.#cliDeviceFlow.watchDeviceApproval(input);
  }

  /** The person a browser cookie names, for the approval page's three routes. */
  async #cliBrowserSession(headers: Headers): Promise<CliBrowserSession | null> {
    const verification = await this.verifyBrowserSession({ headers });
    if (verification.kind === "anonymous") return null;
    const resolution = await this.resolveBrowserSession({ verified: verification.verified });

    return resolution.kind === "signed_in" ? resolution.session.user : null;
  }

  issueProjectCliSession(input: {
    userId: string;
    organizationId: string;
    projectId: string;
    clientLabel: string;
  }): Promise<CliSessionTokens> {
    return this.#cliDeviceFlow.issueProjectSession(input);
  }

  refreshCliSession(input: { refreshToken: string }): Promise<CliSessionTokens> {
    return this.#cliDeviceFlow.rotateSession(input);
  }

  findCliTokenRecordsForUser(input: { userId: string }): Promise<CliTokenRecordEntry[]> {
    return this.#cliSessions.findTokenRecordsForUser(input);
  }

  revokeCliTokens(input: {
    userId: string;
    tokenKeys?: readonly string[] | undefined;
  }): Promise<{ revokedCount: number }> {
    return this.#cliSessions.revokeTokens(input);
  }

  async countUsage(input: { at: number }): Promise<AuthUsageCount> {
    return { signedInUsers: await this.#sessions.countSignedInUsers(input) };
  }

  async countUsageForMembers({
    memberUserIds,
    at,
  }: {
    memberUserIds: readonly string[];
    at: number;
  }): Promise<AuthUsageCount> {
    return {
      signedInUsers: await this.#sessions.countSignedInUsersAmong({ userIds: memberUserIds, at }),
    };
  }

  findSessionUsersSince(input: {
    userIds: readonly string[];
    since: number;
  }): Promise<readonly string[]> {
    return this.#sessions.findSessionUsersSince(input);
  }

  listBrowserSessions(input: {
    userId: string;
    currentSessionId?: string | undefined;
  }): Promise<readonly BrowserSessionInventoryEntry[]> {
    return this.#sessions.listBrowserSessions(input);
  }

  endBrowserSession(input: {
    userId: string;
    sessionId: string;
    currentSessionId?: string | undefined;
  }): Promise<{ ended: number }> {
    return this.#sessions.endBrowserSession(input);
  }

  recordPageOpened(input: {
    userId: string;
    browserSessionId: string | null;
    page: AppPage;
    impersonatorId?: string | undefined;
  }): Promise<void> {
    return this.#appPageOpened.record(input);
  }

  endBrowserSessionsForIdentifier(input: {
    userId: string;
    identifierId: string;
  }): Promise<{ ended: number }> {
    return this.#sessions.endBrowserSessionsForIdentifier(input);
  }

  revokeAllBrowserSessions(input: BrowserSessionsEnding): Promise<void> {
    return this.#sessions.revokeAllBrowserSessions(input);
  }

  revokeBrowserSession(input: { sessionId: string }): Promise<void> {
    return this.#sessions.revokeBrowserSession(input);
  }

  revokeOtherBrowserSessions(input: { userId: string; keepSessionId: string }): Promise<void> {
    return this.#sessions.revokeOtherBrowserSessions(input);
  }

  deactivateUser(input: UserLifecycleChangeInput): Promise<UserProfile> {
    return this.#accounts.deactivate(input);
  }

  deactivateAccount(input: { userId: string; caller: UserCaller }): Promise<void> {
    return this.#accounts.deactivateAsCaller(input);
  }

  changeUserEmail(input: UpdateUserEmailInput): Promise<UserProfile> {
    return this.#accounts.changeEmail(input);
  }

  setOwnFirstPassword(input: SetOwnFirstPasswordInput): Promise<void> {
    return this.#ownPasswords.setFirst(input);
  }

  changeOwnPassword(input: ChangeOwnPasswordInput): Promise<void> {
    return this.#ownPasswords.change(input);
  }

  unlinkOwnAccount(input: UnlinkUserAccountInput): Promise<void> {
    return this.#ownSignInMethods.unlink(input);
  }

  registerCredentialAccount(input: RegisterCredentialAccountInput): Promise<CreatedUser> {
    return this.#registrations.register(input);
  }

  /** Meters through the counter every process supplies, the same one the token
   *  check counts against — a throttle refuses by its own code, never as an
   *  absent collaborator. specs/identity/signin-signup-screens.feature. */
  async isWithinBudget(
    input: Readonly<{ key: string; windowSeconds: number; max: number }>,
  ): Promise<Readonly<{ allowed: boolean; retryAfterSeconds?: number | undefined }>> {
    const decision = await this.#rateLimits.check(input.key, {
      requests: input.max,
      seconds: input.windowSeconds,
    });

    return { allowed: decision.allowed, retryAfterSeconds: decision.retryAfterSeconds };
  }

  route(
    input: Readonly<{ identifier: string | null; breakGlass: boolean }>,
  ): Promise<RoutingDecision> {
    return this.#dependencies.identity.routeSignIn(input);
  }

  async addressIsRegistered(input: Readonly<{ email: string }>): Promise<boolean> {
    return this.requireSignUp().addressIsRegistered(input);
  }

  async assertSignUpOrigin(
    input: Readonly<{ origin: string | null; referer: string | null }>,
  ): Promise<void> {
    this.#door.assertSignUpOrigin(input);
  }

  async requestSignUpVerification(input: Readonly<{ email: string }>): Promise<void> {
    return this.requireSignUp().requestVerification(input);
  }

  async requestNewAccountVerification(
    input: Readonly<{
      email: string;
      callbackUrl?: string;
      firstTouch?: FirstTouch;
      captchaToken?: string;
      callerCountry?: string | null;
    }>,
  ): Promise<SignUpVerificationRequest> {
    return this.requireSignUp().requestNewAccountVerification(input);
  }

  /** Not awaited: the refusal goes out at once, and the record logs its own failures. */
  recordBlockedSignUp(input: BlockedSignUpRefusal): void {
    void this.#blockedSignUps.record(input);
  }

  findBlockedSignUp(input: Readonly<{ blockId: string }>): Promise<BlockedSignUp[]> {
    return this.#blockedSignUps.find(input);
  }

  /** Metered on the caller rather than the address, like the token check's own probe. */
  async sendMyAddressConfirmation(
    input: Readonly<{ actorId: string; email: string | null; codeChallenge: string }>,
  ): Promise<EmailIdentifierAdded> {
    if (!input.email) throw new NoAddressToConfirmError();
    await this.#addressConfirmation.assertCanSend();

    const budget = await this.isWithinBudget({
      key: `auth.sendMyAddressConfirmation:${input.actorId}`,
      windowSeconds: 60 * 60,
      max: 10,
    });
    if (!budget.allowed) {
      throw new FrontDoorRateLimitedError("Too many attempts. Please try again later.", {
        retryAfterSeconds: budget.retryAfterSeconds,
      });
    }

    return this.#dependencies.identity.sendOwnAddressConfirmation({
      userId: input.actorId,
      email: input.email,
      codeChallenge: input.codeChallenge,
    });
  }

  getMyAddressConfirmation(
    input: Readonly<{ email: string | null }>,
  ): Promise<AddressConfirmation> {
    return this.#addressConfirmation.getForCaller(input);
  }

  getSignUpEnrollment(
    input: Readonly<{ email: string; addressProof: string }>,
  ): Promise<SignUpEnrollment> {
    return this.#signUpEnrollment.getEnrollment(input);
  }

  getPriorSession(input: Readonly<{ headers: Headers }>): Promise<PriorSession> {
    return this.#priorSessions.explain(input);
  }

  findSessionAmr(input: { sessionId: string }): Promise<string[]> {
    return this.#twoStep.findSessionAmr(input);
  }

  findAssertedAmrForIdentifiers(input: {
    userIds: readonly string[];
    identifierIds: readonly string[];
  }): Promise<string[]> {
    return this.#twoStep.findAssertedAmr(input);
  }

  disableTwoStepVerification(input: {
    headers: Headers;
    password?: string | undefined;
    code: string;
  }): Promise<void> {
    return this.#twoStep.disable(input);
  }

  async claimSignUpAddressProof(
    input: Readonly<{ token: string; email: string }>,
  ): Promise<boolean> {
    return this.requireSignUp().claimAddressProof(input);
  }

  async claimUnconfirmedSignUpAddressProof(
    input: Readonly<{ token: string; email: string }>,
  ): Promise<boolean> {
    return this.requireSignUp().claimUnconfirmedAddressProof(input);
  }

  linkProviderAccount(
    input: Readonly<{
      userId: string;
      connectionId: string | null;
      provider: string;
      subject: string;
      normalizedEmail: string;
    }>,
  ): Promise<void> {
    return this.#providerAccountLinks.link(input);
  }

  async #createProviderAccount(row: ProviderAccountRow): Promise<void> {
    const context = await (await this.betterAuth()).$context;
    await context.internalAdapter.createAccount(row);
  }

  /** Invitations are organization's; the code is the authorization. */
  readInviteLanding(input: Readonly<{ inviteCode: string }>): Promise<InviteLanding> {
    return this.#dependencies.organizations.getInviteLanding(input);
  }

  requestFreshInvite(input: Readonly<{ inviteCode: string }>): Promise<void> {
    return this.#dependencies.organizations.requestFreshInvite(input);
  }

  resolveAuthProvider(): Promise<string> {
    const authProviders = this.#authProviders;
    if (!authProviders) {
      throw new AuthUnavailableError({
        capability: "sign-in mode configuration, so it cannot name this deployment's auth provider",
        processName: this.#processName,
      });
    }
    return authProviders.resolve();
  }

  /** The ceremony, or the refusal that names why this process has none. */
  private requireSignUp(): SignUpVerificationService {
    if (!this.#signUp) {
      throw new AuthUnavailableError({
        capability: "public base URL, so it cannot build a sign-up confirmation link",
        processName: this.#processName,
      });
    }

    return this.#signUp;
  }
}

/** The ceremony this process can run, or nothing where it has no public base URL to link to. */
function buildSignUpVerification({
  publicBaseUrl,
  mail,
  repositories,
  now,
  users,
  route,
  checkSignUp,
  isWithinBudget,
  revokeAllBrowserSessions,
  isEmailUnconfigured,
  challenge,
  recordRefusal,
}: {
  publicBaseUrl: string | undefined;
  mail: SignUpVerificationMailChannel;
  repositories: AuthRepositories;
  now: () => Instant;
  users: UserApi;
  route: SignUpVerificationDeps["route"];
  checkSignUp: SignUpVerificationDeps["checkSignUp"];
  isWithinBudget: SignUpVerificationDeps["isWithinBudget"];
  revokeAllBrowserSessions: SignUpVerificationDeps["revokeAllBrowserSessions"];
  isEmailUnconfigured: SignUpVerificationDeps["isEmailUnconfigured"];
  challenge: SignUpVerificationDeps["challenge"];
  recordRefusal: SignUpVerificationDeps["recordRefusal"];
}): SignUpVerificationService | null {
  if (!publicBaseUrl) return null;

  return SignUpVerificationService.create({
    tokens: repositories.signUpTokens,
    mailer: mail,
    users,
    route,
    checkSignUp,
    isWithinBudget,
    revokeAllBrowserSessions,
    buildVerificationUrl: ({ token, callbackUrl, firstTouch }) =>
      buildSignUpVerificationUrl({ baseUrl: publicBaseUrl, token, callbackUrl, firstTouch }),
    accountExistsLinks: () => ({
      signInUrl: `${publicBaseUrl}/auth/signin`,
      resetPasswordUrl: `${publicBaseUrl}/auth/forgot-password`,
    }),
    isEmailUnconfigured,
    challenge,
    ...(recordRefusal ? { recordRefusal } : {}),
    now,
  });
}

/** Better Auth's account storage, the way its own change- and set-password endpoints write. */
function betterAuthCredentialAccounts(
  betterAuth: () => Promise<BetterAuthTransport>,
): CredentialAccounts {
  const context = async () => (await betterAuth()).$context;
  return {
    findCredential: async ({ userId }) => {
      const account = await (await context()).internalAdapter.findCredentialAccount(userId);
      return account ? { id: account.id, passwordHash: account.password ?? null } : null;
    },
    listAccountIds: async ({ userId }) =>
      (await (await context()).internalAdapter.findAccounts(userId)).map((account) => account.id),
    writePassword: async ({ accountId, passwordHash }) => {
      await (await context()).internalAdapter.updateAccount(accountId, { password: passwordHash });
    },
    linkPassword: async ({ userId, passwordHash }) => {
      await (
        await context()
      ).internalAdapter.linkAccount({
        userId,
        providerId: "credential",
        accountId: userId,
        password: passwordHash,
      });
    },
    deleteAccount: async ({ accountId }) => {
      await (await context()).internalAdapter.deleteAccount(accountId);
    },
    hashPassword: async ({ password }) => (await context()).password.hash(password),
    passwordMatches: async ({ password, hash }) =>
      (await context()).password.verify({ password, hash }),
  };
}

/** The two-factor plugin on the deployment's one Better Auth instance (main's protocol adapter). */
function betterAuthTwoStepProtocol(
  betterAuth: () => Promise<BetterAuthTransport>,
): TwoStepProtocol {
  return {
    verifyTotp: async ({ headers, code }) => {
      await (await betterAuth()).api.verifyTOTP({ body: { code }, headers });
    },
    disableTwoFactor: async ({ headers, password }) => {
      await (
        await betterAuth()
      ).api.disableTwoFactor({
        body: password ? { password } : {},
        headers,
      });
    },
  };
}

/** The members a cutover is asked about, from the module that owns the rows. */
function legacyAccessMemberships(organizations: OrganizationApi): LegacySsoAccessMemberships {
  return {
    listMemberIds: async ({ organizationId }) => {
      const members = await organizations.getAllMembers({ organizationId });
      return members.map((member) => member.id);
    },
  };
}

/** The provider the retiring connection speaks to, from the module that
 *  registered it: auth is told a connection, never a name it does not own. */
function legacyAccessConnections(identity: IdentityApi): LegacySsoAccessConnections {
  return {
    getProvider: (args) => identity.ssoConnectionReads().getProvider(args),
  };
}

/**
 * Where a lock is appended (GAC-09). An address with no account behind it
 * still gets a row — those are precisely the rows an attack shows up in —
 * and no row ever carries the address or the credential that was tried.
 */
function signInSecurityMembers(organizations: OrganizationApi): SignInSecurityMembers {
  return {
    findMemberUserIds: async ({ organizationId }) =>
      (await organizations.getAllMembers({ organizationId })).map((member) => member.id),
    isMember: (input) => organizations.isMember(input),
  };
}

function auditedReleaseEvidence(auditLog: AuditLogApi): SignInSecurityReleaseEvidence {
  return {
    released: async ({ organizationId, userId, actorUserId }) => {
      await auditLog.record({
        userId: actorUserId,
        organizationId,
        action: "identity.sign_in.lock_released",
        targetKind: "user",
        targetId: userId,
      });
    },
  };
}

function auditedLockoutEvidence(auditLog: AuditLogApi): SignInLockoutEvidence {
  return {
    locked: async ({ userId, failedCount, consecutiveLockouts, lockedUntil }) => {
      await auditLog.record({
        ...(userId === null ? {} : { userId }),
        action: "identity.sign_in_locked_out",
        metadata: {
          failedCount,
          consecutiveLockouts,
          lockedUntil: lockedUntil.toString(),
          addressHadAccount: userId !== null,
        },
      });
    },
    escalated: async ({ userId, consecutiveLockouts }) => {
      await auditLog.record({
        ...(userId === null ? {} : { userId }),
        action: "identity.sign_in_lockout_escalated",
        metadata: { consecutiveLockouts, addressHadAccount: userId !== null },
      });
    },
  };
}

/** The deployment's browser-session identity: present whole, or not at all. */
type BetterAuthDeploymentIdentity = Readonly<{
  secret: string;
  baseUrl: string;
  publicBaseUrl?: string | undefined;
  mfaEnrollmentOpen: boolean;
  passkeysEnabled: boolean;
  passkeyHandleSecret: string;
}>;

/**
 * ADR-027's licence questions, answered by enterprise SSO's gate (main's
 * `platformSSOAllowed`). The configured provider applies only when licensed
 * AND mounted; otherwise the door is email mode (main's `resolveAuthProvider`).
 */
export class ModuleBetterAuthFederation extends BetterAuthFederation {
  static create(options: {
    authProvider: string | undefined;
    providerMounted: boolean;
    sso: Pick<SsoApi, "platformAllowed">;
    passkeysEnabled: boolean;
    isSaas: boolean;
    localPasswords: boolean;
    offeredSocialMethods: Pick<OfferedSocialMethodsService, "find" | "findHeldBack">;
  }): ModuleBetterAuthFederation {
    return new ModuleBetterAuthFederation(options);
  }

  private constructor(
    private readonly deployment: {
      authProvider: string | undefined;
      providerMounted: boolean;
      sso: Pick<SsoApi, "platformAllowed">;
      passkeysEnabled: boolean;
      isSaas: boolean;
      localPasswords: boolean;
      offeredSocialMethods: Pick<OfferedSocialMethodsService, "find" | "findHeldBack">;
    },
  ) {
    super();
  }

  federationCapable(): boolean {
    const provider = this.deployment.authProvider?.trim();
    return provider !== undefined && provider !== "" && provider !== "email";
  }

  resolveSignInMethodPolicy(): Promise<SignInMethodPolicy> {
    return SignInMethodPolicyService.create({
      resolveAuthProvider: () => this.resolveAuthProvider(),
      federationLicensed: () => this.platformSsoAllowed(),
      offersPasskeys: () => this.deployment.passkeysEnabled,
      issuesOwnPasswords: () => this.deployment.localPasswords,
      selfHosted: () => !this.deployment.isSaas,
      offeredSocialMethodIds: () => this.deployment.offeredSocialMethods.find(),
      heldBackSocialMethodIds: () => this.deployment.offeredSocialMethods.findHeldBack(),
    }).resolvePolicy();
  }

  platformSsoAllowed(): Promise<boolean> {
    return this.deployment.sso.platformAllowed();
  }

  private async resolveAuthProvider(): Promise<string> {
    const provider = this.deployment.authProvider ?? "email";
    if (provider === "email") return "email";
    if (!(await this.platformSsoAllowed())) return "email";
    return this.deployment.providerMounted ? provider : "email";
  }
}

/** Identity ceremonies over identity's `*Api`: a user delete erases, an account write attaches. */
class IdentityBetterAuthCeremonies extends BetterAuthIdentityCeremonies {
  static create(
    identity: Pick<
      IdentityApi,
      "ceremonies" | "retireWaysInAfterAdoption" | "verifyProvedAddressAfterAdoption"
    >,
  ): IdentityBetterAuthCeremonies {
    return new IdentityBetterAuthCeremonies(identity);
  }

  private constructor(
    private readonly identity: Pick<
      IdentityApi,
      "ceremonies" | "retireWaysInAfterAdoption" | "verifyProvedAddressAfterAdoption"
    >,
  ) {
    super();
  }

  beforeUserDelete(user: { id: string }): Promise<void> {
    return this.identity.ceremonies().beforeUserDelete(user);
  }

  createAccountIdentifier(account: BetterAuthAccountRow): Promise<BetterAuthAccountPin> {
    return this.identity.ceremonies().createAccountIdentifier(account);
  }

  beforeAccountDelete(account: BetterAuthAccountRow): Promise<void> {
    return this.identity.ceremonies().beforeAccountDelete(account);
  }

  retireWaysInAfterAdoption(input: RetireWaysInAfterAdoptionInput): Promise<AdoptionRetirement> {
    return this.identity.retireWaysInAfterAdoption(input);
  }

  verifyProvedAddressAfterAdoption(input: VerifyProvedAddressInput): Promise<void> {
    return this.identity.verifyProvedAddressAfterAdoption(input);
  }
}

/** Every sign-up door's verdict: whether any account exists, then organization's policy. */
function composedCheckSignUp(
  dependencies: Readonly<{
    organizations: Pick<OrganizationApi, "checkSignUp">;
    users: Pick<UserApi, "hasAnyAccount">;
  }>,
): (input: Readonly<{ email: string; door?: SignUpCardDoor }>) => Promise<SignUpVerdict> {
  return async ({ email, door }) =>
    dependencies.organizations.checkSignUp({
      email,
      hasAnyAccount: await dependencies.users.hasAnyAccount(),
      ...(door === undefined ? {} : { door }),
    });
}

/** The lifecycle facts Better Auth's ceremonies record. */
type BetterAuthLifecycle = Pick<
  AuthLifecycleNoticeService,
  "signedUp" | "sessionStarted" | "sessionRenewed" | "ssoAutoAdded"
>;

/** The announcements, over what this process holds: auth's own facts and its error log. */
export class LoggedBetterAuthAnnouncements extends BetterAuthAnnouncements {
  static create({
    logger,
    lifecycle,
  }: {
    logger: Logger;
    lifecycle: BetterAuthLifecycle;
  }): LoggedBetterAuthAnnouncements {
    return new LoggedBetterAuthAnnouncements(logger, lifecycle);
  }

  private constructor(
    private readonly logger: Logger,
    private readonly lifecycle: BetterAuthLifecycle,
  ) {
    super();
  }

  signUpNurturing(input: { userId: string }): void {
    this.lifecycle.signedUp(input);
  }

  reportError(error: unknown): void {
    this.logger.error({ error }, "Better Auth swallowed an error on a best-effort path");
  }

  ssoAutoAddNurturing(input: {
    userId: string;
    organizationId: string;
    organizationName: string;
    role: OrganizationUserRole;
  }): void {
    this.lifecycle.ssoAutoAdded(input);
  }

  sessionNurturing(input: { userId: string }): void {
    this.lifecycle.sessionStarted(input);
  }

  sessionRenewalNurturing(input: { userId: string }): void {
    this.lifecycle.sessionRenewed(input);
  }
}

/**
 * The sign-in router shadow, reported off. `mode()` is the whole switch: `off`
 * returns before the comparison reads, computes or logs anything, so this
 * absence costs exactly what the flag being off costs.
 */
class OffSignInRouterShadow extends SignInRouterShadow {
  static create(): OffSignInRouterShadow {
    return new OffSignInRouterShadow();
  }

  mode(): "off" {
    return "off";
  }

  route(): Promise<RoutingDecision> {
    return Promise.reject(
      new Error("The sign-in router shadow is off in this process and routes nothing"),
    );
  }

  resolveAuthProvider(): Promise<string> {
    return Promise.reject(
      new Error("The sign-in router shadow is off in this process and resolves no provider"),
    );
  }
}

/**
 * The arrival door, asked of the identity module per sign-in rather than
 * resolved once: the service reads the connection each time it decides.
 */
class IdentitySsoArrivals implements SsoArrivalApi {
  static create(identity: IdentityApi): IdentitySsoArrivals {
    return new IdentitySsoArrivals(identity);
  }

  private constructor(private readonly identity: IdentityApi) {}

  admit(args: SsoArrivalAdmission): Promise<void> {
    return this.identity.ssoArrival().admit(args);
  }
}

type BuildBetterAuthOptions = Readonly<{
  /** The deployment's browser-session identity; without it, no instance. */
  identity: BetterAuthDeploymentIdentity;
  /** Shared with the sign-in door, which names an ID token refused for its issuer. */
  idTokenIssuerRefusals?: IdTokenIssuerRefusalChannel;
  /** Where each OAuth provider's profile mapping notes the address, for a refused link. */
  oauthProfileEmails?: OAuthProfileEmailChannel;
  /** Where a sign-up, a session minted or renewed and a domain auto-join are recorded. */
  lifecycle: BetterAuthLifecycle;
  /** Auth's repositories: Better Auth's storage, its session cache and the hooks' rows. */
  repositories: Pick<
    AuthRepositories,
    "betterAuthStorage" | "betterAuthSecondaryStorage" | "betterAuthHooks"
  >;
  /** Whether this tier keeps a shared store, which decides Better Auth's rate-limit storage. */
  sharedStorage: boolean;
  /** The Auth application whose sessions this instance mints and revokes. */
  auth: AuthApiContract;
  /**
   * Where a domain auto-join applies the pending invite an address already holds.
   */
  organizations: Pick<
    OrganizationApi,
    "applyPendingInvite" | "findBySsoDomain" | "createMembership" | "countMembershipsForUser"
  >;
  /** Who the installation lets create an account: the app's composed sign-up verdict. */
  signUpPolicy: SignUpPolicy;
  /** Sends a requested reset link; see {@link passwordResetSender}. */
  sendResetPassword: (reset: { email: string; token: string }) => Promise<void>;
  /** The same user directory the rest of this process serves from. */
  users: UserApi;
  /** Whose connections decide what a federated sign-in arrives into. */
  identityApi: IdentityApi;
  /** The consecutive-failure counter behind account lock-out (GAC-09). */
  signInLockout: SignInAttemptCounter;
  /** The social methods offered now: the rail's set, and the gate on a held-back method's start. */
  offeredSocialMethods: OfferedSocialMethodsService;
  /** The mailbox proofs passkey sign-up checks and spends; refused by name where sign-up is off. */
  signUpProofs: SignUpVerification & SignUpAddressConfirmation;
  /** Whether a proven address still enrols a passkey here; the proof is not read. */
  passkeySignUpEligibility: PasskeySignUpEligibility;
  /** Where an address signs in, or `null` where this process composed no
   *  routing directory - then no connection governs a credential sign-in. */
  signInRouting:
    | ((
        input: Readonly<{ identifier: string | null; breakGlass: boolean }>,
      ) => Promise<RoutingDecision>)
    | null;
  /** `"email"`, or the federated provider id this deployment mounted. */
  authProvider: string | undefined;
  /** Every provider's registration, from which the ones this deployment names mount. */
  signInProviders: SignInProviderConfiguration;
  /** Enterprise SSO, which shapes those providers for Better Auth (ARCHITECTURE §3.3). */
  sso: Pick<SsoApi, "getSignInProviderMounts" | "platformAllowed">;
  /** Whether this is the hosted product rather than a self-hosted install. */
  isSaas: boolean;
  /** D09: whether this deployment issues its own passwords beside its provider. */
  localPasswords: boolean;
  /** `SSO_TRUSTED_IDP_ORIGINS`, and the worktree simulator's URL: the two
   *  static ways an origin is trusted without a registered connection. */
  trustedIdpOrigins: string | undefined;
  idpSimulatorUrl: string | undefined;
  socialProviderBases: SocialProviderBases;
  /** Whether this is a production deployment — the simulator is trusted
   *  nowhere else, because it signs whatever it is asked to sign. */
  isProduction: boolean;
  logger: Logger;
}>;

/**
 * Builds this deployment's Better Auth instance on first use, never during
 * construction, because it asks the SSO peer. Built ONCE per process: a second
 * instance over one cookie namespace would answer whoever happened to ask it.
 */
async function buildBetterAuth(options: BuildBetterAuthOptions): Promise<BetterAuthTransport> {
  const { identity, logger, signInRouting } = options;

  logger.warn(
    {
      absent: ["sign-in-router-shadow"],
    },
    "Better Auth composed by the auth module: it runs identity's storage adapter and it runs no sign-in router shadow",
  );

  const providerMounted = isNamedProviderMounted(options.signInProviders);
  if (options.signInProviders.provider !== "email" && !providerMounted) {
    logger.warn(
      { provider: options.signInProviders.provider },
      "AUTH_PROVIDER names a provider this deployment cannot mount — starting in email mode; check the provider id against the self-hosting SSO docs and that its client credentials are set",
    );
  }

  const { socialProviders, genericOAuthConfigs } = await options.sso.getSignInProviderMounts({
    baseUrl: identity.baseUrl,
    onMicrosoftProfile: (profile) => options.identityApi.moveLegacyMicrosoftAccountKey({ profile }),
  });

  return createBetterAuthTransport({
    auth: options.auth,
    idTokenIssuerRefusals: options.idTokenIssuerRefusals,
    users: options.users,
    database: options.repositories.betterAuthHooks,
    secondaryStorage: options.repositories.betterAuthSecondaryStorage,
    sharedStorage: options.sharedStorage,
    storage: options.identityApi.createStorageAdapter(
      options.repositories.betterAuthStorage.engines(),
    ),
    deployment: {
      baseUrl: identity.baseUrl,
      publicBaseUrl: identity.publicBaseUrl,
      secret: identity.secret,
      emailPasswordEnabled: isEmailPasswordEnabled({
        authProvider: options.authProvider,
        isSaas: options.isSaas,
        localPasswords: options.localPasswords,
      }),
      mfaEnrollmentOpen: identity.mfaEnrollmentOpen,
      passkeysEnabled: identity.passkeysEnabled,
      passkeyHandleSecret: identity.passkeyHandleSecret,
      trustedIdpOrigins: options.trustedIdpOrigins,
      idpSimulatorUrl: options.idpSimulatorUrl,
      socialProviderBases: options.socialProviderBases,
      isProduction: options.isProduction,
      socialProviders: capturingProfileEmails({
        providers: socialProviders,
        channel: options.oauthProfileEmails,
      }),
      genericOAuthConfigs: genericOAuthConfigs.map(
        (config) => options.oauthProfileEmails?.capturing(config) ?? config,
      ),
    },
    federation: ModuleBetterAuthFederation.create({
      authProvider: options.authProvider,
      providerMounted,
      sso: options.sso,
      passkeysEnabled: identity.passkeysEnabled,
      isSaas: options.isSaas,
      localPasswords: options.localPasswords,
      offeredSocialMethods: options.offeredSocialMethods,
    }),
    identity: IdentityBetterAuthCeremonies.create(options.identityApi),
    invites: options.organizations,
    organizations: options.organizations,
    announcements: LoggedBetterAuthAnnouncements.create({
      logger,
      lifecycle: options.lifecycle,
    }),
    shadow: OffSignInRouterShadow.create(),
    arrivals: IdentitySsoArrivals.create(options.identityApi),
    ssoActivity: {
      record: (args) => options.identityApi.ssoActivity().record(args),
    },
    linkProposals: {
      proposeLink: (input) => options.identityApi.identity().proposeLink(input),
    },
    ssoAssertions: {
      decide: (args) => options.identityApi.ssoAssertion().decide(args),
      resolveUser: (args) => options.identityApi.ssoAssertion().resolveUser(args),
    },
    ssoIssuers: SsoRegisteredIssuersService.create({
      issuers: {
        findIssuersForConnection: (args) =>
          options.identityApi.ssoIssuers().findIssuersForConnection(args),
        findIssuersForDomain: (args) => options.identityApi.ssoIssuers().findIssuersForDomain(args),
        findEndpointOrigins: (args) => options.identityApi.ssoIssuers().findEndpointOrigins(args),
      },
      logger,
    }),
    mintClaims: { claimsForMint: (args) => options.identityApi.claimsForMint(args) },
    ssoMigration: {
      decideAccountLink: (args) =>
        options.identityApi.ssoMigrationCallbacks().decideAccountLink(args),
      authorizeAndRecordAuthentication: (args) =>
        options.identityApi.ssoMigrationCallbacks().authorizeAndRecordAuthentication(args),
    },
    signUpVerification: options.signUpProofs,
    sendResetPassword: options.sendResetPassword,
    signInLockout: options.signInLockout,
    offeredSocialMethodIds: () => options.offeredSocialMethods.find(),
    findGoverningConnections: async ({ email }) => {
      if (signInRouting === null) return [];
      const decision = await signInRouting({ identifier: email, breakGlass: false });
      if (decision.outcome !== "redirect_to_connection") return [];
      return decision.methodSet.flatMap((method) =>
        method.connectionId === null
          ? []
          : [{ connectionId: method.connectionId, methodId: method.id }],
      );
    },
    signUpPolicy: options.signUpPolicy,
    ...(options.oauthProfileEmails ? { signUpRequest: options.oauthProfileEmails } : {}),
    passkeySignUpEligibility: options.passkeySignUpEligibility,
    credentialGuard: CredentialSessionGuard.create(
      CredentialSignInPolicyService.create({
        routing: signInRouting === null ? null : { route: signInRouting },
        connections: {
          getOrganization: (args) => options.identityApi.ssoConnectionReads().getOrganization(args),
        },
        recovery: {
          findGrants: (args) => options.identityApi.ssoBreakGlass().findGrants(args),
        },
      }),
    ),
  });
}

/** Each mounted social provider, its profile mapping noting the address it maps. */
function capturingProfileEmails<P extends Record<string, unknown>>({
  providers,
  channel,
}: {
  providers: P;
  channel: OAuthProfileEmailChannel | undefined;
}): P {
  if (!channel) return providers;
  const wrapped: Record<string, unknown> = {};
  for (const [id, config] of Object.entries(providers)) {
    wrapped[id] =
      typeof config === "object" && config !== null ? channel.capturing(config) : config;
  }
  return { ...providers, ...wrapped };
}
