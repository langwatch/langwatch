/**
 * A refused sign-up through the real auth app: memory rate limits, memory refusal tally and a
 * recording Slack channel, so the budgets and the card are the ones production runs.
 * @see specs/auth/rate-limiting.feature
 * @see specs/internal-notices/slack-notices.feature
 */
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { SsoApi } from "@langwatch/enterprise-sso-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { IdentityApi } from "@langwatch/identity-contract";
import type { SlackNoticeMessage } from "@langwatch/internal-slack";
import type { NotificationService, SendEmailCommand } from "@langwatch/notification-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import {
  MemoryAuthChannels,
  MemorySignupAnnouncementChannel,
} from "../../channels/memory/memory.auth.channels.ts";
import { MemoryAuthRepositories } from "../../repositories/memory/memory.auth.repositories.ts";
import { SIGN_UP_REQUESTS_PER_HOUR_FOR_ALL_CALLERS } from "../../services/signup-verification.service.ts";
import { AuthModule } from "../auth.app.ts";
import { NO_SIGN_IN_PROVIDERS } from "./support/sign-in-providers.ts";
import { TestUserApi } from "./support/test-user-api.ts";

const THROWAWAY_DOMAIN = "temp-mail.cc";

async function bootAuth() {
  const sent: SendEmailCommand[] = [];
  const notifications = createApiFixture<NotificationService>({
    getMailDelivery: async () => ({
      provider: "smtp",
      smtpConfigured: true,
      smtpSendsCredentials: false,
      misconfigured: false,
    }),
    sendEmail: async (message) => {
      sent.push(message);
    },
  });
  const channels = await MemoryAuthChannels.create({ bound: { notifications } });
  const app = await AuthModule.create({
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
      },
      cliRefreshTokenTtlSeconds: undefined,
      turnstileSiteKey: undefined,
      isSaas: true,
      signInProviders: NO_SIGN_IN_PROVIDERS,
      signUpMode: "open",
      publicBaseUrl: "https://app.acme.test",
      nodeEnvironment: "test",
    },
    repositories: MemoryAuthRepositories.create(),
    dependencies: {
      projects: createApiFixture<ProjectApi>(),
      users: new TestUserApi({
        findByEmail: async () => null,
        hasAnyAccount: async () => true,
      }) as never,
      apiKeys: {} as never,
      featureFlags: {} as never,
      identity: createApiFixture<IdentityApi>({
        createStorageAdapter: ({ legacyEngine }) => legacyEngine,
        routeSignIn: async () => ({
          outcome: "route_to_signup",
          methodSet: [],
          reasonCode: "identifier_unknown",
        }),
      }),
      organizations: createApiFixture<OrganizationApi>({
        checkSignUp: async ({ email }) =>
          email.endsWith(`@${THROWAWAY_DOMAIN}`)
            ? { allowed: false, reason: "disposable_email" }
            : { allowed: true, via: "open" },
      }),
      entitlements: createApiFixture<EntitlementApi>(),
      notifications,
      sso: createApiFixture<SsoApi>(),
      authz: createApiFixture<AuthzApi>({}),
      auditLog: createApiFixture<AuditLogApi>(),
    },
    channels,
    resources: { own: () => undefined } as never,
    secrets: new ScopedSecrets(async (_handle, build) => build(void 0)),
  });
  const slack = channels.signupAnnouncements;
  if (!(slack instanceof MemorySignupAnnouncementChannel)) throw new Error("no recording channel");
  return { app, sent, posted: slack.posted };
}

const cardText = (message: SlackNoticeMessage | undefined) => JSON.stringify(message ?? null);

describe("a sign-up refused through the auth app", () => {
  describe("when the address is on a throwaway domain", () => {
    /** @scenario "A refused sign-up is announced on the signups channel" */
    it("refuses it and posts the full address, the reason and the caller's country", async () => {
      const { app, posted } = await bootAuth();

      await expect(
        app.requestNewAccountVerification({
          email: `riley@${THROWAWAY_DOMAIN}`,
          callerCountry: "NL",
        }),
      ).rejects.toMatchObject({ code: "auth_sign_up_disposable_email" });

      await vi.waitFor(() => expect(posted).toHaveLength(1));
      expect(cardText(posted[0])).toContain(`Blocked sign up: riley@${THROWAWAY_DOMAIN}`);
      expect(cardText(posted[0])).toContain("Throwaway email domain · NL");
    });

    /** @scenario "A request refused by a sign-up check does not spend the shared ceiling" */
    it("leaves the shared ceiling untouched, so a real sign-up still gets its link", async () => {
      const { app, sent } = await bootAuth();

      for (let n = 0; n <= SIGN_UP_REQUESTS_PER_HOUR_FOR_ALL_CALLERS; n += 1) {
        await app
          .requestNewAccountVerification({ email: `junk${n}@${THROWAWAY_DOMAIN}` })
          .catch(() => undefined);
      }

      await expect(app.requestNewAccountVerification({ email: "sam@acme.com" })).resolves.toEqual({
        sent: true,
      });
      expect(sent.map((message) => message.to)).toEqual(["sam@acme.com"]);
    });
  });

  describe("when every caller together has spent the hour's sign-up links", () => {
    /** @scenario "Sign-up links for every caller together have an hourly ceiling" */
    it("refuses the next one with the wait, mails nothing for it and announces it", async () => {
      const { app, sent, posted } = await bootAuth();
      for (let n = 0; n < SIGN_UP_REQUESTS_PER_HOUR_FOR_ALL_CALLERS; n += 1) {
        await app.requestNewAccountVerification({ email: `person${n}@acme.com` });
      }

      await expect(
        app.requestNewAccountVerification({ email: "late@acme.com", callerCountry: "DE" }),
      ).rejects.toMatchObject({
        code: "auth_rate_limited",
        meta: { retryAfterSeconds: expect.any(Number) },
      });

      expect(sent).toHaveLength(SIGN_UP_REQUESTS_PER_HOUR_FOR_ALL_CALLERS);
      await vi.waitFor(() => expect(posted).toHaveLength(1));
      expect(cardText(posted[0])).toContain("Blocked sign up: late@acme.com");
      expect(cardText(posted[0])).toContain("Hourly sign-up ceiling for everyone reached · DE");
    }, 60_000);
  });
});
