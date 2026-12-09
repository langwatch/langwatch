/**
 * A sign-up auth refuses itself, through the real auth app over memory stores: the refused address
 * kept by `blockId`, and one `sign_up_blocked` fact without it (ADR-228 decision 1).
 * @see specs/internal-notices/sign-up-cards.feature
 * @see specs/auth/rate-limiting.feature
 */
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import { SIGN_UP_BLOCKED_EVENT_TYPE } from "@langwatch/auth-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { SsoApi } from "@langwatch/enterprise-sso-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { createTenantId } from "@langwatch/eventing";
import type { IdentityApi } from "@langwatch/identity-contract";
import type { NotificationService, SendEmailCommand } from "@langwatch/notification-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { MemoryAuthChannels } from "../../channels/memory/memory.auth.channels.ts";
import {
  MemorySignUpChallengeChannel,
  TURNSTILE_TEST_SECRETS,
} from "../../channels/memory/memory.sign-up-challenge.channel.ts";
import { RecordSignUpBlockedCommand } from "../../eventing/auth-lifecycle.commands.ts";
import type {
  RecordSignUpBlockedCommandData,
  SignUpBlockedEvent,
} from "../../eventing/auth-lifecycle.events.ts";
import { MemoryAuthRepositories } from "../../repositories/memory/memory.auth.repositories.ts";
import { SIGN_UP_REQUESTS_PER_HOUR_FOR_ALL_CALLERS } from "../../services/signup-verification.service.ts";
import { AuthModule } from "../auth.app.ts";
import { NO_SIGN_IN_PROVIDERS } from "./support/sign-in-providers.ts";
import { TestUserApi } from "./support/test-user-api.ts";

const THROWAWAY_DOMAIN = "temp-mail.cc";
const BANNED_DOMAIN = "banned.example";

async function bootAuth({ challenge }: { challenge?: "fails" } = {}) {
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
  const memoryChannels = await MemoryAuthChannels.create({ bound: { notifications } });
  const channels =
    challenge === "fails"
      ? {
          ...memoryChannels,
          signUpChallenge: MemorySignUpChallengeChannel.create({
            secretKey: TURNSTILE_TEST_SECRETS.alwaysFails,
          }),
        }
      : memoryChannels;
  const repositories = MemoryAuthRepositories.create();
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
    repositories,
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
        checkSignUp: async ({ email }) => {
          if (email.endsWith(`@${THROWAWAY_DOMAIN}`)) {
            return { allowed: false, reason: "disposable_email" };
          }
          if (email.endsWith(`@${BANNED_DOMAIN}`))
            return { allowed: false, reason: "banned_domain" };
          return { allowed: true, via: "open" };
        },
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
  /** The facts the auth_lifecycle pipeline would store, run through auth's own command. */
  const facts: SignUpBlockedEvent[] = [];
  const recordSignUpBlocked = vi.fn(async (data: RecordSignUpBlockedCommandData) => {
    const command = { tenantId: createTenantId(data.tenantId), aggregateId: data.blockId };
    facts.push(...new RecordSignUpBlockedCommand().handle({ ...command, type: "record", data }));
  });
  const ignored = { send: async () => undefined };
  app.connectLifecycle({
    recordSessionStarted: ignored,
    recordSsoAutoAdded: ignored,
    recordSignedUp: ignored,
    recordAppPageOpened: ignored,
    recordSignUpBlocked: { send: recordSignUpBlocked },
  });
  return { app, sent, facts, recordSignUpBlocked, blockedSignUps: repositories.blockedSignUps };
}

/** The one fact auth recorded, once the fire-and-forget send settled. */
async function onlyFact(facts: SignUpBlockedEvent[]): Promise<SignUpBlockedEvent> {
  await vi.waitFor(() => expect(facts).toHaveLength(1));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const [fact, ...more] = facts;
  if (!fact || more.length > 0) throw new Error(`expected one fact, got ${facts.length}`);
  return fact;
}

describe("a sign-up auth refuses itself", () => {
  describe("when the caller fails the human check", () => {
    /** @scenario "A rate limit or a failed human check reaches the person's card" */
    it("records one sign_up_blocked fact holding no address, and keeps the address by its blockId", async () => {
      const { app, facts } = await bootAuth({ challenge: "fails" });

      await expect(
        app.requestNewAccountVerification({
          email: "morgan@temp-mail.example",
          captchaToken: "a-token",
          callerCountry: "NL",
        }),
      ).rejects.toMatchObject({ code: "auth_sign_up_challenge_failed" });

      const fact = await onlyFact(facts);
      expect(fact.type).toBe(SIGN_UP_BLOCKED_EVENT_TYPE);
      expect(fact.data).toEqual({
        blockId: expect.any(String),
        reason: "challenge_failed",
        door: "email",
        country: "NL",
        occurredAt: expect.any(Number),
      });
      expect(JSON.stringify(fact)).not.toContain("morgan");
      await expect(app.findBlockedSignUp({ blockId: fact.data.blockId })).resolves.toEqual([
        {
          email: "morgan@temp-mail.example",
          reason: "challenge_failed",
          door: "email",
          country: "NL",
          occurredAt: fact.data.occurredAt,
        },
      ]);
    });
  });

  describe("when the caller has spent its own budget", () => {
    /** @scenario "A rate limit or a failed human check reaches the person's card" */
    it("records the refusal the transport hands it as one fact, its address findable by blockId", async () => {
      const { app, facts } = await bootAuth();

      app.recordBlockedSignUp({
        email: "riley@acme.com",
        reason: "caller_rate_limited",
        door: "email",
        country: null,
      });

      const fact = await onlyFact(facts);
      expect(fact.data).toMatchObject({ reason: "caller_rate_limited", country: null });
      expect(JSON.stringify(fact)).not.toContain("riley");
      await expect(app.findBlockedSignUp({ blockId: fact.data.blockId })).resolves.toEqual([
        expect.objectContaining({ email: "riley@acme.com", reason: "caller_rate_limited" }),
      ]);
    });
  });

  describe("when the fact cannot be sent", () => {
    it("refuses the person exactly as before", async () => {
      const { app, recordSignUpBlocked } = await bootAuth({ challenge: "fails" });
      recordSignUpBlocked.mockRejectedValue(new Error("event store down"));

      await expect(
        app.requestNewAccountVerification({ email: "morgan@acme.com", captchaToken: "a-token" }),
      ).rejects.toMatchObject({ code: "auth_sign_up_challenge_failed" });
      await vi.waitFor(() => expect(recordSignUpBlocked).toHaveBeenCalledTimes(1));
    });
  });

  describe("when the address cannot be kept", () => {
    it("tries the write twice, then records no fact, so organization never chases a missing address", async () => {
      const { app, blockedSignUps, recordSignUpBlocked } = await bootAuth();
      const record = vi.spyOn(blockedSignUps, "record").mockRejectedValue(new Error("redis down"));

      app.recordBlockedSignUp({
        email: "riley@acme.example",
        reason: "caller_rate_limited",
        door: "email",
        country: null,
      });

      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(record).toHaveBeenCalledTimes(2);
      expect(recordSignUpBlocked).not.toHaveBeenCalled();
    });
  });

  it("finds nothing for a blockId it never kept", async () => {
    const { app } = await bootAuth();

    await expect(app.findBlockedSignUp({ blockId: "signupblock_unknown" })).resolves.toEqual([]);
  });
});

describe("a sign-up organization's policy refuses", () => {
  describe("when the address is on a throwaway domain", () => {
    it("refuses it and records no auth fact: the refusal is organization's", async () => {
      const { app, facts, recordSignUpBlocked } = await bootAuth();

      await expect(
        app.requestNewAccountVerification({
          email: `riley@${THROWAWAY_DOMAIN}`,
          callerCountry: "NL",
        }),
      ).rejects.toMatchObject({ code: "auth_sign_up_disposable_email" });

      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(recordSignUpBlocked).not.toHaveBeenCalled();
      expect(facts).toEqual([]);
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

  describe("when the address is on a banned domain", () => {
    it("refuses it with the same words as a throwaway address, and records no auth fact", async () => {
      const { app, recordSignUpBlocked } = await bootAuth();

      await expect(
        app.requestNewAccountVerification({ email: `riley@${BANNED_DOMAIN}` }),
      ).rejects.toMatchObject({ code: "auth_sign_up_disposable_email" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(recordSignUpBlocked).not.toHaveBeenCalled();
    });
  });
});

describe("when every caller together has spent the hour's sign-up links", () => {
  /** @scenario "Sign-up links for every caller together have an hourly ceiling" */
  it("refuses the next one with the wait, mails nothing for it and records it", async () => {
    const { app, sent, facts } = await bootAuth();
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
    const fact = await onlyFact(facts);
    expect(fact.data).toMatchObject({ reason: "all_callers_rate_limited", country: "DE" });
  }, 60_000);
});
