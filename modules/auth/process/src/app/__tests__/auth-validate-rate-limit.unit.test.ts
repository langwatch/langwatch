import type { AuditLogApi } from "@langwatch/audit-log-contract";
import { AuthValidateRateLimitedError } from "@langwatch/auth-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { SsoApi } from "@langwatch/enterprise-sso-contract";
/**
 * The token check counts its callers: past the registry's per-minute ceiling
 * the answer is the handled 429, not another probe of the token store.
 *
 * @see specs/auth/auth-rest-family-mounted.feature
 */
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { IdentityApi } from "@langwatch/identity-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { resolveRequestBound } from "@langwatch/plans";
import type { ProjectApi } from "@langwatch/project-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryAuthChannels } from "../../channels/memory/memory.auth.channels.ts";
import type { AuthRepositories } from "../../repositories/auth.repositories.ts";
import { MemoryAuthRepositories } from "../../repositories/memory/memory.auth.repositories.ts";
import { AuthModule } from "../auth.app.ts";
import { NO_SIGN_IN_PROVIDERS } from "./support/sign-in-providers.ts";
import { TestUserApi } from "./support/test-user-api.ts";

const CEILING = resolveRequestBound("authValidatePerIpPerMinute", "ENTERPRISE");

/** The limiter repository, over a memory counter, remembering the window each check named. */
function countingLimiter() {
  const counts = new Map<string, number>();
  const windows: ({ requests: number; seconds: number } | undefined)[] = [];

  const rateLimiter = {
    check: async (key: string, limit?: { requests: number; seconds: number }) => {
      windows.push(limit);
      const used = (counts.get(key) ?? 0) + 1;
      counts.set(key, used);
      const requests = limit?.requests ?? 1;

      return used <= requests ? { allowed: true } : { allowed: false, retryAfterSeconds: 60 };
    },
  };

  return { rateLimiter, windows };
}

/** The memory repositories, metering through the counting limiter instead of their own. */
function withRateLimits(
  memory: MemoryAuthRepositories,
  rateLimits: AuthRepositories["rateLimits"],
): AuthRepositories {
  return {
    sessions: memory.sessions,
    cliSessions: memory.cliSessions,
    cliRotations: memory.cliRotations,
    signUpTokens: memory.signUpTokens,
    signInLocks: memory.signInLocks,
    rateLimits,
    blockedSignUps: memory.blockedSignUps,
    betterAuthStorage: memory.betterAuthStorage,
    betterAuthSecondaryStorage: memory.betterAuthSecondaryStorage,
    betterAuthHooks: memory.betterAuthHooks,
    passkeys: memory.passkeys,
    directory: memory.directory,
    pendingSsoSetup: memory.pendingSsoSetup,
    sessionCache: memory.sessionCache,
  };
}

async function appFor(
  limiter: ReturnType<typeof countingLimiter>["rateLimiter"],
): Promise<AuthModule> {
  return AuthModule.create({
    config: {
      sessionUrl: undefined,
      mfaEnrollmentOpen: false,
      passkeysEnabled: false,
      passkeyHandleSecret: undefined,
      trustedIdpOrigins: undefined,
      idpSimulatorUrl: undefined,
      localPasswords: false,
      socialProviderBases: {
        google: undefined,
        github: undefined,
        gitlab: undefined,
        microsoft: undefined,
        claude: undefined,
      },
      cliRefreshTokenTtlSeconds: undefined,
      turnstileSiteKey: undefined,
      isSaas: false,
      signInProviders: NO_SIGN_IN_PROVIDERS,
      signUpMode: "open",
      publicBaseUrl: undefined,
      nodeEnvironment: undefined,
    },
    repositories: withRateLimits(MemoryAuthRepositories.create(), limiter),
    dependencies: {
      projects: createApiFixture<ProjectApi>(),
      users: new TestUserApi({}) as never,
      apiKeys: {
        findResolvedToken: async () => ({ project: { slug: "acme" } }),
      } as never,
      featureFlags: {} as never,
      identity: createApiFixture<IdentityApi>({
        createStorageAdapter: ({ legacyEngine }) => legacyEngine,
      }),
      organizations: createApiFixture<OrganizationApi>(),
      entitlements: createApiFixture<EntitlementApi>(),
      notifications: createApiFixture<NotificationService>(),
      sso: createApiFixture<SsoApi>(),
      authz: createApiFixture<AuthzApi>({}),
      auditLog: createApiFixture<AuditLogApi>({
        record: async () => ({ id: "audit", occurredAt: 0 }),
      }),
    },
    channels: await MemoryAuthChannels.create({
      bound: { notifications: createApiFixture<NotificationService>() },
    }),
    resources: { own: () => undefined } as never,
    secrets: new ScopedSecrets(async (_handle, build) => build(void 0)),
  });
}

describe("given the token check behind the registry's per-IP ceiling", () => {
  describe("when one caller probes past the ceiling", () => {
    it("answers the ceiling's worth of probes, then refuses with the handled 429", async () => {
      const { rateLimiter, windows } = countingLimiter();
      const app = await appFor(rateLimiter);

      for (let probe = 0; probe < CEILING; probe += 1) {
        await expect(
          app.validateProjectAuthToken({ token: "tok", callerAddress: "1.2.3.4" }),
        ).resolves.toEqual({ projectSlug: "acme" });
      }

      const refusal = await app
        .validateProjectAuthToken({ token: "tok", callerAddress: "1.2.3.4" })
        .catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(AuthValidateRateLimitedError);
      expect(refusal).toMatchObject({ code: "auth_validate_rate_limited", httpStatus: 429 });
      expect(windows).toEqual(
        Array.from({ length: CEILING + 1 }, () => ({ requests: CEILING, seconds: 60 })),
      );
    });

    it("counts each caller apart, so one caller's refusal leaves another untouched", async () => {
      const { rateLimiter } = countingLimiter();
      const app = await appFor(rateLimiter);

      for (let probe = 0; probe <= CEILING; probe += 1) {
        await app
          .validateProjectAuthToken({ token: "tok", callerAddress: "1.2.3.4" })
          .catch(() => null);
      }

      await expect(
        app.validateProjectAuthToken({ token: "tok", callerAddress: "5.6.7.8" }),
      ).resolves.toEqual({ projectSlug: "acme" });
    });
  });

  describe("when the door resolved no address for the call", () => {
    it("still counts it, under the one unknown caller", async () => {
      const { rateLimiter, windows } = countingLimiter();
      const app = await appFor(rateLimiter);

      await expect(
        app.validateProjectAuthToken({ token: "tok", callerAddress: null }),
      ).resolves.toEqual({ projectSlug: "acme" });

      expect(windows).toHaveLength(1);
    });
  });
});
