/**
 * The Turnstile keys through the installed auth module: config and the secrets chain decide
 * whether a new address must pass the challenge (ADR-211). Memory rows, a recording mailer.
 */
import { ApiKeyApi } from "@langwatch/api-key-contract";
import { AuditLogApi } from "@langwatch/audit-log-contract";
import { AuthApi } from "@langwatch/auth-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import { SsoApi } from "@langwatch/enterprise-sso-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { IdentityApi } from "@langwatch/identity-contract";
import { NotificationService, type SendEmailCommand } from "@langwatch/notification-contract";
import type * as Observability from "@langwatch/observability";
import { OrganizationApi } from "@langwatch/organization-contract";
import { bootInstalledProcess } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { ProjectApi } from "@langwatch/project-contract";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import type * as TestHarness from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { UserApi } from "@langwatch/user-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { authProcessModule } from "../../auth.module.ts";
import { TURNSTILE_TEST_SECRETS } from "../../channels/memory/memory.sign-up-challenge.channel.ts";
import { NO_SIGN_IN_PROVIDERS } from "./support/sign-in-providers.ts";

const authLog = vi.hoisted(() => ({
  loggerName: "langwatch:auth",
  lines: [] as { level: number; msg?: string; [field: string]: unknown }[],
}));

vi.mock("@langwatch/observability", async (importOriginal) => {
  const original = await importOriginal<typeof Observability>();
  const harness = await vi.importActual<typeof TestHarness>("@langwatch/test-harness");
  const captured = harness.createTestLogger();
  authLog.lines = captured.lines;
  return {
    ...original,
    createLogger: (name: string, options?: Parameters<typeof original.createLogger>[1]) =>
      name === authLog.loggerName ? captured.logger : original.createLogger(name, options),
  };
});

const WARN_LEVEL = 40;
/** The boot warnings a half-set Turnstile deployment logs, read by the key each one names. */
const turnstileWarnings = () =>
  authLog.lines.filter((line) => line.level === WARN_LEVEL && "missingTurnstileKey" in line);

beforeEach(() => {
  authLog.lines.splice(0);
});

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
  return bootInstalledProcess({
    role: "api",
    modules: [authProcessModule],
    config: {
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
          claude: undefined,
        },
        cliRefreshTokenTtlSeconds: undefined,
        isSaas: true,
        signInProviders: NO_SIGN_IN_PROVIDERS,
        signUpMode: "open",
        publicBaseUrl: "https://app.acme.test",
        nodeEnvironment: "test",
        turnstileSiteKey: siteKey,
      },
    },
    stores: memoryStores(),
    secrets: (owner, declared) => resolver.scopeTo(owner, declared),
    peers: [
      testPeer({
        token: UserApi,
        instance: createApiFixture<UserApi>({
          findByEmail: async () => null,
          hasAnyAccount: async () => true,
        }),
      }),
      testPeer({ token: ApiKeyApi, instance: createApiFixture<ApiKeyApi>() }),
      testPeer({ token: FeatureFlagApi, instance: createApiFixture<FeatureFlagApi>() }),
      testPeer({
        token: IdentityApi,
        instance: createApiFixture<IdentityApi>({
          createStorageAdapter: ({ legacyEngine }) => legacyEngine,
          routeSignIn: async () => ({
            outcome: "route_to_signup",
            methodSet: [],
            reasonCode: "identifier_unknown",
          }),
        }),
      }),
      testPeer({
        token: OrganizationApi,
        instance: createApiFixture<OrganizationApi>({
          checkSignUp: async () => ({ allowed: true, via: "open" }),
        }),
      }),
      testPeer({ token: AuditLogApi, instance: createApiFixture<AuditLogApi>() }),
      testPeer({ token: EntitlementApi, instance: createApiFixture<EntitlementApi>() }),
      testPeer({
        token: NotificationService,
        instance: createApiFixture<NotificationService>({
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
      }),
      testPeer({ token: SsoApi, instance: createApiFixture<SsoApi>() }),
      testPeer({ token: AuthzApi, instance: createApiFixture<AuthzApi>() }),
      testPeer({ token: ProjectApi, instance: createApiFixture<ProjectApi>() }),
    ],
  });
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
        expect(runtime.service(AuthApi).offersSignUpChallenge()).toBe(true);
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
      "offers no challenge and mails a new address its link without a token, with %s",
      async (_label, siteKey, secretKey) => {
        const sent: SendEmailCommand[] = [];
        const runtime = await bootAuth({ sent, siteKey, secretKey });
        try {
          expect(runtime.service(AuthApi).offersSignUpChallenge()).toBe(false);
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

  describe("given a deployment with only one of the two keys", () => {
    /** @scenario "A deployment with only one Turnstile key warns at boot" */
    it.each([
      ["only the site key", ALWAYS_FAILS_SITE_KEY, undefined, "TURNSTILE_SECRET_KEY"],
      ["only the secret key", undefined, TURNSTILE_TEST_SECRETS.alwaysFails, "TURNSTILE_SITE_KEY"],
    ] as const)(
      "warns at boot, with %s, naming the key that is missing",
      async (_label, siteKey, secretKey, missingTurnstileKey) => {
        const runtime = await bootAuth({ sent: [], siteKey, secretKey });
        try {
          expect(turnstileWarnings()).toEqual([expect.objectContaining({ missingTurnstileKey })]);
        } finally {
          await runtime.stop();
        }
      },
    );

    /** @scenario "A deployment with only one Turnstile key warns at boot" */
    it.each([
      ["both keys", ALWAYS_PASSES_SITE_KEY, TURNSTILE_TEST_SECRETS.alwaysPasses],
      ["neither key", undefined, undefined],
    ] as const)("logs no such warning with %s", async (_label, siteKey, secretKey) => {
      const runtime = await bootAuth({ sent: [], siteKey, secretKey });
      try {
        expect(turnstileWarnings()).toEqual([]);
      } finally {
        await runtime.stop();
      }
    });
  });
});
