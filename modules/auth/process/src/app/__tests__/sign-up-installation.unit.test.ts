import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import { AuthApi } from "@langwatch/auth-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { SsoApi } from "@langwatch/enterprise-sso-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { IdentityApi } from "@langwatch/identity-contract";
import type {
  MailDeliveryView,
  NotificationService,
  SendEmailCommand,
} from "@langwatch/notification-contract";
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
import { NO_SIGN_IN_PROVIDERS } from "./support/sign-in-providers.ts";

/** A signed-out sign-up through the installed auth module, memory rows and a recording mailer. */
async function bootAuth({
  sent,
  mailDelivery = {
    provider: "smtp",
    smtpConfigured: true,
    smtpSendsCredentials: false,
    misconfigured: false,
  },
}: {
  sent: SendEmailCommand[];
  mailDelivery?: MailDeliveryView;
}) {
  const resolver = SecretsResolver.over(SecretsChain.start({ environment: {} }));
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
          claude: undefined,
        },
        cliRefreshTokenTtlSeconds: undefined,
        turnstileSiteKey: undefined,
        isSaas: false,
        signInProviders: NO_SIGN_IN_PROVIDERS,
        signUpMode: "open",
        publicBaseUrl: "https://app.acme.test",
        nodeEnvironment: "test",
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
        getMailDelivery: async () => mailDelivery,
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

describe("sign-up installation", () => {
  describe("when a signed-out visitor asks for a new account's confirmation link", () => {
    it("mails the link, built on this deployment's public address", async () => {
      const sent: SendEmailCommand[] = [];
      const runtime = await bootAuth({ sent });
      try {
        await runtime.service(AuthApi).requestNewAccountVerification({ email: "Sam@Acme.com" });

        expect(sent).toHaveLength(1);
        expect(sent[0]?.to).toBe("sam@acme.com");
        expect(sent[0]?.html).toContain("https://app.acme.test/auth/signup?verify=");
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("when the sign-up request carries the first touch it began with", () => {
    /** @scenario "A sign-up confirmed on another device keeps the first touch the link carries" */
    it("mails a link that carries the campaign, the site's referrer and visitor id", async () => {
      const sent: SendEmailCommand[] = [];
      const runtime = await bootAuth({ sent });
      try {
        await runtime.service(AuthApi).requestNewAccountVerification({
          email: "sam@acme.com",
          firstTouch: {
            utmSource: "linkedin",
            utmCampaign: "launch week",
            referrer: "https://langwatch.ai/pricing",
            websiteDistinctId: "019a7c2e-1b2c-7d3e-8f40-123456789abc",
          },
        });

        const href = /href="(https:\/\/app\.acme\.test\/auth\/signup\?verify=[^"]+)"/.exec(
          sent[0]?.html ?? "",
        )?.[1];
        const link = new URL((href ?? "").replaceAll("&amp;", "&"));
        expect(link.searchParams.get("verify")).toBeTruthy();
        expect(link.searchParams.get("utm_source")).toBe("linkedin");
        expect(link.searchParams.get("utm_campaign")).toBe("launch week");
        expect(link.searchParams.get("lw_referrer")).toBe("https://langwatch.ai/pricing");
        expect(link.searchParams.get("lw_did")).toBe("019a7c2e-1b2c-7d3e-8f40-123456789abc");
        expect(link.searchParams.get("lw_ft")).toBe("1");
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("when this installation has no email configured at all", () => {
    /** @scenario "An installation that cannot send email signs up with a password and leaves the address unconfirmed" */
    it("mails nothing and answers the unconfirmed proof a password sign-up spends", async () => {
      const sent: SendEmailCommand[] = [];
      const runtime = await bootAuth({
        sent,
        mailDelivery: { smtpConfigured: false, smtpSendsCredentials: false, misconfigured: false },
      });
      try {
        const answer = await runtime
          .service(AuthApi)
          .requestNewAccountVerification({ email: "sam@acme.com" });

        expect(answer).toEqual({ sent: false, addressProof: expect.any(String) });
        expect(sent).toEqual([]);
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("when the email provider this installation names cannot be used", () => {
    /** @scenario "A misconfigured email provider keeps sign-up on the mailed link" */
    it("issues no unconfirmed proof and attempts the mailed link", async () => {
      const sent: SendEmailCommand[] = [];
      const runtime = await bootAuth({
        sent,
        mailDelivery: { smtpConfigured: false, smtpSendsCredentials: false, misconfigured: true },
      });
      try {
        await expect(
          runtime.service(AuthApi).requestNewAccountVerification({ email: "sam@acme.com" }),
        ).resolves.toEqual({ sent: true });
        expect(sent).toHaveLength(1);
      } finally {
        await runtime.stop();
      }
    });
  });
});
