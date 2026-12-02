/**
 * The Turnstile keys through the installed auth module: config and the secrets chain decide
 * whether a new address must pass the challenge (ADR-211). Memory rows, a recording mailer.
 */
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import { AuthApi } from "@langwatch/auth-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { SsoApi } from "@langwatch/enterprise-sso-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { IdentityApi } from "@langwatch/identity-contract";
import type { NotificationService, SendEmailCommand } from "@langwatch/notification-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApp } from "@langwatch/process";
import { memoryStores, resolvedSecrets } from "@langwatch/process-stores";
import type { ProjectApi } from "@langwatch/project-contract";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { authProcessModule } from "../../auth.module.ts";
import { TURNSTILE_TEST_SECRETS } from "../../channels/memory/memory.sign-up-challenge.channel.ts";
import { NO_SIGN_IN_PROVIDERS } from "./support/sign-in-providers.ts";

const ALWAYS_PASSES_SITE_KEY = "1x00000000000000000000AA";
const ALWAYS_FAILS_SITE_KEY = "2x00000000000000000000AB";
const DUMMY_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";

async function bootAuth({
  sent,
  siteKey,
  secretKey,
}: {
  sent: SendEmailCommand[];
  siteKey: string | undefined;
  secretKey: string | undefined;
}) {
  const environment = secretKey === undefined ? {} : { TURNSTILE_SECRET_KEY: secretKey };
  const resolver = SecretsResolver.over(SecretsChain.start({ environment }).withEnv());
  return createApp({ role: "api", secrets: (owner, declared) => resolver.scopeTo(owner, declared) })
    .withModules([authProcessModule])
    .withStores(memoryStores())
    .withEncryption({ encrypt: (value: string) => value, decrypt: (value: string) => value })
    .withSecrets(resolvedSecrets({}))
    .withConfig({
      auth: {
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
        },
        cliRefreshTokenTtlSeconds: undefined,
        isSaas: true,
        signInProviders: NO_SIGN_IN_PROVIDERS,
        signUpMode: "open",
        publicBaseUrl: "https://app.acme.test",
        nodeEnvironment: "test",
        turnstileSiteKey: siteKey,
      },
    })
    .withObservability((observability) => observability.withLogging(createTestLogger().logger))
    .provide({
      user: createApiFixture<UserApi>({
        findByEmail: async () => null,
        hasAnyAccount: async () => true,
      }),
      "api-key": createApiFixture<ApiKeyApi>(),
      "feature-flag": createApiFixture<FeatureFlagApi>(),
      identity: createApiFixture<IdentityApi>({
        createStorageAdapter: ({ legacyEngine }) => legacyEngine,
        routeSignIn: async () => ({
          outcome: "route_to_signup",
          methodSet: [],
          reasonCode: "identifier_unknown",
        }),
      }),
      organization: createApiFixture<OrganizationApi>({
        checkSignUp: async () => ({ allowed: true, via: "open" }),
      }),
      "audit-log": createApiFixture<AuditLogApi>(),
      entitlement: createApiFixture<EntitlementApi>(),
      notification: createApiFixture<NotificationService>({
        getMailDelivery: async () => ({
          provider: "smtp",
          smtpConfigured: true,
          smtpSendsCredentials: false,
          misconfigured: false,
        }),
        sendEmail: async (message) => {
          sent.push(message);
        },
      }),
      sso: createApiFixture<SsoApi>(),
      authz: createApiFixture<AuthzApi>(),
      project: createApiFixture<ProjectApi>(),
    })
    .boot();
}

describe("the sign-up challenge in an installed auth module", () => {
  describe("given Cloudflare's always-fail test keys", () => {
    /** @scenario "A deployment with both Turnstile keys refuses a sign-up whose challenge fails" */
    it("refuses a new address's link by code and mails nothing", async () => {
      const sent: SendEmailCommand[] = [];
      const runtime = await bootAuth({
        sent,
        siteKey: ALWAYS_FAILS_SITE_KEY,
        secretKey: TURNSTILE_TEST_SECRETS.alwaysFails,
      });
      try {
        await expect(
          runtime
            .service(AuthApi)
            .requestNewAccountVerification({ email: "new@acme.com", captchaToken: DUMMY_TOKEN }),
        ).rejects.toMatchObject({ code: "auth_sign_up_challenge_failed" });
        expect(sent).toEqual([]);
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("given Cloudflare's always-pass test keys", () => {
    /** @scenario "A deployment with both Turnstile keys refuses a sign-up whose challenge fails" */
    it("mails a token-carrying request and refuses one without a token", async () => {
      const sent: SendEmailCommand[] = [];
      const runtime = await bootAuth({
        sent,
        siteKey: ALWAYS_PASSES_SITE_KEY,
        secretKey: TURNSTILE_TEST_SECRETS.alwaysPasses,
      });
      try {
        await expect(
          runtime.service(AuthApi).requestNewAccountVerification({ email: "new@acme.com" }),
        ).rejects.toMatchObject({ code: "auth_sign_up_challenge_failed" });
        await expect(
          runtime
            .service(AuthApi)
            .requestNewAccountVerification({ email: "new@acme.com", captchaToken: DUMMY_TOKEN }),
        ).resolves.toEqual({ sent: true });
        expect(sent).toHaveLength(1);
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("given a deployment without both keys", () => {
    /** @scenario "A deployment without both Turnstile keys asks for no challenge" */
    it.each([
      ["no keys", undefined, undefined],
      ["only the site key", ALWAYS_FAILS_SITE_KEY, undefined],
      ["only the secret key", undefined, TURNSTILE_TEST_SECRETS.alwaysFails],
    ] as const)(
      "mails a new address its link without a token, with %s",
      async (_label, siteKey, secretKey) => {
        const sent: SendEmailCommand[] = [];
        const runtime = await bootAuth({ sent, siteKey, secretKey });
        try {
          await expect(
            runtime.service(AuthApi).requestNewAccountVerification({ email: "new@acme.com" }),
          ).resolves.toEqual({ sent: true });
          expect(sent).toHaveLength(1);
        } finally {
          await runtime.stop();
        }
      },
    );
  });
});
