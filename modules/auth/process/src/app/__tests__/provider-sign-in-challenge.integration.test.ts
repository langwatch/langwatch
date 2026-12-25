/**
 * @vitest-environment node
 * The Turnstile keys through the installed auth module and its real `/api/auth` router: a social
 * sign-in start reaches Google only after a passed check (ADR-211 v5). Memory rows throughout.
 * @see modules/auth/specs/turnstile-provider-sign-in.feature
 * @see modules/auth/specs/turnstile-invites.feature
 * @see modules/auth/specs/turnstile-password-sign-in.feature
 */
import { ApiKeyApi } from "@langwatch/api-key-contract";
import {
  BearerIdentity,
  bindMiddlewareContext,
  callerAddressContext,
  RestHost,
} from "@langwatch/api/rest";
import { AuditLogApi } from "@langwatch/audit-log-contract";
import { AuthApi } from "@langwatch/auth-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import { SsoApi } from "@langwatch/enterprise-sso-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { IdentityApi } from "@langwatch/identity-contract";
import { NotificationService } from "@langwatch/notification-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import { bootInstalledProcess } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { ProjectApi } from "@langwatch/project-contract";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { authProcessModule } from "../../auth.module.ts";
import { TURNSTILE_TEST_SECRETS } from "../../channels/memory/memory.sign-up-challenge.channel.ts";
import { authRest } from "../../transport/auth.rest.ts";
import { NO_SIGN_IN_PROVIDERS } from "./support/sign-in-providers.ts";

const BASE_URL = "https://app.acme.test";
const ALWAYS_PASSES_SITE_KEY = "1x00000000000000000000AA";
const ALWAYS_FAILS_SITE_KEY = "2x00000000000000000000AB";
const DUMMY_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";

async function bootAuth({
  siteKey,
  secretKey,
}: {
  siteKey: string | undefined;
  secretKey: string | undefined;
}) {
  const environment = {
    NEXTAUTH_SECRET: "test-session-secret",
    ...(secretKey === undefined ? {} : { TURNSTILE_SECRET_KEY: secretKey }),
  };
  const resolver = SecretsResolver.over(SecretsChain.start({ environment }).withEnv());
  return bootInstalledProcess({
    role: "api",
    modules: [authProcessModule],
    config: {
      auth: {
        sessionUrl: BASE_URL,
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
          findConfiguredSignInSecurityPolicies: async () => [],
          findSignInSecurityPoliciesForUser: async () => [],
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
          sendEmail: async () => {},
        }),
      }),
      testPeer({
        token: SsoApi,
        instance: createApiFixture<SsoApi>({
          getSignInProviderMounts: async () => ({
            socialProviders: {
              google: { clientId: "test-google-client", clientSecret: "test-google-secret" },
            },
            genericOAuthConfigs: [],
          }),
          platformAllowed: async () => false,
        }),
      }),
      testPeer({ token: AuthzApi, instance: createApiFixture<AuthzApi>() }),
      testPeer({ token: ProjectApi, instance: createApiFixture<ProjectApi>() }),
    ],
  });
}

/** The installed module's own `/api/auth` router, mounted as the api process mounts it. */
function doorOf(runtime: Awaited<ReturnType<typeof bootAuth>>) {
  const closed = BearerIdentity.create({ name: "unconfigured", token: void 0 });
  const host = RestHost.create({
    authz: restTestAuthorization().forRequest(),
    identities: {
      project: closed,
      organization: closed,
      api_key: closed,
      instance_admin: closed,
      browser: closed,
    },
    bearers: () => closed,
    audit: { record: async () => {} },
    middlewareContext: [bindMiddlewareContext(callerAddressContext, () => "198.51.100.11")],
  });
  host.mount(authRest.router(), () => runtime.module(authProcessModule).provided);
  return host.app;
}

/** The browser's "Continue with Google" start, carrying a challenge token or none. */
async function startGoogleSignIn({
  runtime,
  token,
}: {
  runtime: Awaited<ReturnType<typeof bootAuth>>;
  token?: string;
}): Promise<{ status: number; body: { code?: string; url?: string } }> {
  const response = await doorOf(runtime).request(`${BASE_URL}/api/auth/sign-in/social`, {
    method: "POST",
    headers: {
      origin: BASE_URL,
      "content-type": "application/json",
      ...(token === undefined ? {} : { "x-turnstile-token": token }),
    },
    body: JSON.stringify({ provider: "google", callbackURL: "/" }),
  });
  return {
    status: response.status,
    body: (await response.json()) as { code?: string; url?: string },
  };
}

const GOOGLE_AUTHORIZE = /^https:\/\/accounts\.google\.com\//;

describe("a social sign-in start through an installed auth module", () => {
  describe("given Cloudflare's always-fail test keys", () => {
    /** @scenario "An installed auth module with both Turnstile keys refuses a provider sign-in without a passed check" */
    it("refuses the start with a token and without one", async () => {
      const runtime = await bootAuth({
        siteKey: ALWAYS_FAILS_SITE_KEY,
        secretKey: TURNSTILE_TEST_SECRETS.alwaysFails,
      });
      try {
        for (const token of [DUMMY_TOKEN, undefined]) {
          await expect(startGoogleSignIn({ runtime, token })).resolves.toMatchObject({
            status: 403,
            body: { code: "auth_human_check_failed" },
          });
        }
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("given Cloudflare's always-pass test keys", () => {
    /** @scenario "An installed auth module with both Turnstile keys refuses a provider sign-in without a passed check" */
    it("hands a token-carrying start to Google and refuses one without a token", async () => {
      const runtime = await bootAuth({
        siteKey: ALWAYS_PASSES_SITE_KEY,
        secretKey: TURNSTILE_TEST_SECRETS.alwaysPasses,
      });
      try {
        await expect(startGoogleSignIn({ runtime })).resolves.toMatchObject({
          status: 403,
          body: { code: "auth_human_check_failed" },
        });
        const started = await startGoogleSignIn({ runtime, token: DUMMY_TOKEN });
        expect(started.status).toBe(200);
        expect(started.body.url).toMatch(GOOGLE_AUTHORIZE);
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("given a deployment without both keys", () => {
    /** @scenario "An installed auth module without both Turnstile keys starts a provider sign-in without a token" */
    it.each([
      ["no keys", undefined, undefined],
      ["only the site key", ALWAYS_FAILS_SITE_KEY, undefined],
      ["only the secret key", undefined, TURNSTILE_TEST_SECRETS.alwaysFails],
    ] as const)(
      "hands the start to Google without a token, with %s",
      async (_label, siteKey, secretKey) => {
        const runtime = await bootAuth({ siteKey, secretKey });
        try {
          const started = await startGoogleSignIn({ runtime });
          expect(started.status).toBe(200);
          expect(started.body.url).toMatch(GOOGLE_AUTHORIZE);
        } finally {
          await runtime.stop();
        }
      },
    );
  });
});

/** The browser's password sign-in, carrying a challenge token or none. */
async function signInWithPassword({
  runtime,
  token,
}: {
  runtime: Awaited<ReturnType<typeof bootAuth>>;
  token?: string;
}): Promise<{ status: number; body: { code?: string } }> {
  const response = await doorOf(runtime).request(`${BASE_URL}/api/auth/sign-in/email`, {
    method: "POST",
    headers: {
      origin: BASE_URL,
      "content-type": "application/json",
      ...(token === undefined ? {} : { "x-turnstile-token": token }),
    },
    body: JSON.stringify({ email: "nobody@acme.test", password: "not-a-password-1" }),
  });
  return { status: response.status, body: (await response.json()) as { code?: string } };
}

/** The answer to a password that was checked and found wrong. */
const PASSWORD_CHECKED = { status: 401, body: { code: "identity_sign_in_refused" } };

describe("a password sign-in through an installed auth module", () => {
  describe("given Cloudflare's always-fail test keys", () => {
    /** @scenario "An installed auth module with both Turnstile keys refuses a password sign-in without a passed check" */
    it("refuses the sign-in with a token and without one", async () => {
      const runtime = await bootAuth({
        siteKey: ALWAYS_FAILS_SITE_KEY,
        secretKey: TURNSTILE_TEST_SECRETS.alwaysFails,
      });
      try {
        for (const token of [DUMMY_TOKEN, undefined]) {
          await expect(signInWithPassword({ runtime, token })).resolves.toMatchObject({
            status: 403,
            body: { code: "auth_human_check_failed" },
          });
        }
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("given Cloudflare's always-pass test keys", () => {
    /** @scenario "An installed auth module with both Turnstile keys refuses a password sign-in without a passed check" */
    it("checks the password of a token-carrying sign-in and refuses one without a token", async () => {
      const runtime = await bootAuth({
        siteKey: ALWAYS_PASSES_SITE_KEY,
        secretKey: TURNSTILE_TEST_SECRETS.alwaysPasses,
      });
      try {
        await expect(signInWithPassword({ runtime })).resolves.toMatchObject({
          status: 403,
          body: { code: "auth_human_check_failed" },
        });
        await expect(signInWithPassword({ runtime, token: DUMMY_TOKEN })).resolves.toMatchObject(
          PASSWORD_CHECKED,
        );
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("given a deployment without both keys", () => {
    /** @scenario "An installed auth module without both Turnstile keys checks a password without a token" */
    it.each([
      ["no keys", undefined, undefined],
      ["only the site key", ALWAYS_FAILS_SITE_KEY, undefined],
      ["only the secret key", undefined, TURNSTILE_TEST_SECRETS.alwaysFails],
    ] as const)(
      "checks the password without a token, with %s",
      async (_label, siteKey, secretKey) => {
        const runtime = await bootAuth({ siteKey, secretKey });
        try {
          await expect(signInWithPassword({ runtime })).resolves.toMatchObject(PASSWORD_CHECKED);
        } finally {
          await runtime.stop();
        }
      },
    );
  });
});

describe("auth's human check, as organization asks it of invitations", () => {
  const ask = (runtime: Awaited<ReturnType<typeof bootAuth>>, token: string | undefined) =>
    runtime.service(AuthApi).assertHumanCheckPassed({
      token,
      callerAddress: "198.51.100.11",
      purpose: "invite_acceptance",
    });

  /** @scenario "Auth's human check refuses a missing or failed token and passes a good one" */
  it("passes a token with the always-pass keys and refuses none", async () => {
    const runtime = await bootAuth({
      siteKey: ALWAYS_PASSES_SITE_KEY,
      secretKey: TURNSTILE_TEST_SECRETS.alwaysPasses,
    });
    try {
      await expect(ask(runtime, DUMMY_TOKEN)).resolves.toBeUndefined();
      await expect(ask(runtime, undefined)).rejects.toMatchObject({
        code: "auth_human_check_failed",
        httpStatus: 403,
      });
    } finally {
      await runtime.stop();
    }
  });

  /** @scenario "Auth's human check refuses a missing or failed token and passes a good one" */
  it("refuses a token with the always-fail keys", async () => {
    const runtime = await bootAuth({
      siteKey: ALWAYS_FAILS_SITE_KEY,
      secretKey: TURNSTILE_TEST_SECRETS.alwaysFails,
    });
    try {
      await expect(ask(runtime, DUMMY_TOKEN)).rejects.toMatchObject({
        code: "auth_human_check_failed",
      });
    } finally {
      await runtime.stop();
    }
  });

  /** @scenario "Auth's human check asks nothing without both Turnstile keys" */
  it("passes without a token when no keys are set", async () => {
    const runtime = await bootAuth({ siteKey: undefined, secretKey: undefined });
    try {
      await expect(ask(runtime, undefined)).resolves.toBeUndefined();
    } finally {
      await runtime.stop();
    }
  });
});
