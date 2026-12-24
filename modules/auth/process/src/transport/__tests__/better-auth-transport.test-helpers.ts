import {
  IdentityVerificationExpiredError,
  NO_SESSION_CLAIMS,
  type SsoArrivalApi,
  type SsoAssertionApi,
  type SsoAuthenticationActivityApi,
  type SsoMigrationCallbackApi,
} from "@langwatch/identity-contract";
/**
 * The process's Better Auth transport, built from stand-ins for every port it
 * takes. Shared by the tests that read the instance's OPTIONS rather than call
 * it — the plugin list, the account-linking guard, the password verifier.
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";
import { memoryAdapter } from "better-auth/adapters/memory";

import type { LinkProposals } from "../../channels/http/http.better-auth-hooks.channel.ts";
import {
  createBetterAuthTransport,
  type BetterAuthDeploymentConfiguration,
} from "../../channels/http/http.better-auth.channel.ts";
import { CredentialSessionGuard } from "../../channels/http/http.credential-session-guard.channel.ts";
import type { BetterAuthHooksRepository } from "../../repositories/better-auth-hooks.repository.ts";
import { MemoryAuthSessionRepository } from "../../repositories/memory/memory.auth-session.repository.ts";
import type { MemoryAuthDatabase } from "../../repositories/memory/memory.auth.database.ts";
import { MemoryBetterAuthSecondaryStorageRepository } from "../../repositories/memory/memory.better-auth-secondary-storage.repository.ts";
import { signInSecurityFixture } from "../../services/__tests__/sign-in-security.fixture.ts";
import { BrowserSessionService } from "../../services/browser-session.service.ts";
import { CredentialSignInPolicyService } from "../../services/credential-sign-in-policy.service.ts";

export function deployment(
  overrides: Partial<BetterAuthDeploymentConfiguration> = {},
): BetterAuthDeploymentConfiguration {
  return {
    baseUrl: "https://app.langwatch.test",
    secret: "test-secret",
    emailPasswordEnabled: true,
    mfaEnrollmentOpen: false,
    passkeysEnabled: false,
    passkeyHandleSecret: "test-passkey-secret",
    socialProviders: {},
    genericOAuthConfigs: [],
    trustedIdpOrigins: undefined,
    idpSimulatorUrl: undefined,
    isProduction: false,
    ...overrides,
  };
}

export function betterAuthTransportFor(
  overrides: Partial<BetterAuthDeploymentConfiguration> = {},
  /** The collaborators a test needs to be real, over the refusing stand-ins. */
  ports: Partial<Parameters<typeof createBetterAuthTransport>[0]> = {},
) {
  return createBetterAuthTransport({
    auth: {} as never,
    /** A completed reset lifts the forced-reset mark; nothing else is read unless a test asks. */
    database: createApiFixture<BetterAuthHooksRepository>({
      clearPasswordResetRequirement: async () => undefined,
    }),
    storage: memoryAdapter({
      user: [],
      session: [],
      account: [],
      verification: [],
      ssoProvider: [],
    }),
    deployment: deployment(overrides),
    federation: {
      federationCapable: () => false,
      resolveSignInMethodPolicy: async () => ({}) as never,
      platformSsoAllowed: async () => false,
    } as never,
    identity: {
      beforeUserDelete: async () => undefined,
      createAccountIdentifier: async () => ({ pinned: false }),
      beforeAccountDelete: async () => undefined,
      retireWaysInAfterAdoption: async () => ({ retired: 0, complete: true }),
      verifyProvedAddressAfterAdoption: async () => undefined,
    } as never,
    invites: {
      applyPendingInvite: async () => ({ applied: false }),
    },
    /** No organization claims any domain, and nobody belongs to one. */
    organizations: {
      findBySsoDomain: async () => null,
      createMembership: async () => ({ outcome: "created", seat: "MEMBER", pending: false }),
      countMembershipsForUser: async () => 0,
    },
    announcements: {
      signUpNurturing: () => undefined,
      reportError: () => undefined,
      ssoAutoAddNurturing: () => undefined,
      sessionNurturing: () => undefined,
      sessionRenewalNurturing: () => undefined,
    } as never,
    shadow: {
      mode: () => "off",
      route: async () => undefined,
      resolveAuthProvider: async () => "credential",
    } as never,
    arrivals: createApiFixture<SsoArrivalApi>({ admit: async () => undefined }),
    ssoActivity: createApiFixture<SsoAuthenticationActivityApi>({ record: async () => undefined }),
    linkProposals: createApiFixture<LinkProposals>(),
    ssoMigration: createApiFixture<SsoMigrationCallbackApi>({
      decideAccountLink: async () => ({ kind: "not_migrating" }),
    }),
    ssoAssertions: createApiFixture<SsoAssertionApi>({
      decide: async () => ({ action: "continue" }),
      resolveUser: async () => ({ action: "continue" }),
    }),
    /** Nothing registered: a test that needs an origin trusted says so. */
    ssoIssuers: { issuersForRequest: async () => [] },
    /** No routing directory, so no organization connection governs a
     *  credential sign-in; a test that needs one supplies its own guard. */
    /** No organization has set a threshold, so nothing is ever locked out. */
    signInLockout: signInSecurityFixture({ now: nowInstant }).lockout,
    findGoverningConnections: async () => [],
    /** Every mounted social method is offered: no release flag holds one back. */
    offeredSocialMethodIds: async () => ["google", "github", "gitlab", "microsoft", "claude"],
    /** Sign-up is open, as on an installation that sets neither variable. */
    signUpPolicy: {
      checkSignUp: async () => ({ allowed: true, via: "open" }),
      recordSignUpRefusal: async () => undefined,
      screenSignUp: async () => ({ outcome: "off" }),
      linkSignUpScreening: async () => undefined,
      linkSignUpAccount: async () => undefined,
    },
    passkeySignUpEligibility: { enrolsLocally: async () => true },
    credentialGuard: CredentialSessionGuard.create(
      CredentialSignInPolicyService.create({
        routing: null,
        connections: { getOrganization: async () => ({ organizationId: "org-absent" }) },
        recovery: { findGrants: async () => [] },
      }),
    ),
    sendResetPassword: async () => undefined,
    sharedStorage: false,
    secondaryStorage: MemoryBetterAuthSecondaryStorageRepository.create(),
    signUpVerification: {
      completeVerification: async () => {
        throw new IdentityVerificationExpiredError();
      },
      validateAddressProof: async () => false,
      claimAddressProof: async () => false,
    },
    users: {} as never,
    mintClaims: { claimsForMint: async () => NO_SESSION_CLAIMS },
    ...ports,
  });
}

/** user's created-fact door, noting each account it was asked to record. */
export function recordingUsers() {
  const recorded: string[] = [];
  const users = createApiFixture<Pick<UserApi, "recordCreated">>({
    recordCreated: async ({ id }) => void recorded.push(id),
  });
  return { users, recorded };
}

/**
 * auth's own session revocation over the memory store Better Auth writes, with no session cache:
 * ending a session deletes its row. Only the docs keys it would end (api-key's) are answered here.
 */
export function browserSessionsOver({ memory }: { memory: MemoryAuthDatabase }) {
  return BrowserSessionService.create({
    sessions: MemoryAuthSessionRepository.create({ memory }),
    cache: null,
    identityEmails: undefined,
    users: createApiFixture<UserApi>({}, "UserApi"),
    sessionBound: signInSecurityFixture({ now: nowInstant }).sessionBound,
    docsKeys: { revokeDocsSessionKeys: async () => ({ revoked: true as const }) },
    now: nowInstant,
  });
}

/** A browser session somebody holds on the account, as Better Auth stores one. */
export function seedLiveSession({
  memory,
  userId,
}: {
  memory: MemoryAuthDatabase;
  userId: string;
}): string {
  const now = new Date();
  const id = `session-${userId}-${memory.db.Session.length + 1}`;
  memory.db.Session.push({
    id,
    userId,
    sessionToken: `token-${userId}-${memory.db.Session.length + 1}`,
    createdAt: now,
    updatedAt: now,
    lastSeenAt: now,
    expires: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
  });
  return id;
}
