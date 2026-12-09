/**
 * @vitest-environment node
 * One account per inbox through the installed organization and user modules over their memory
 * stores (ADR-221): only licensing, a peer, is a fixture.
 * @see specs/auth/sign-up-one-account-per-inbox.feature
 * @see modules/organization/specs/plus-address-domains.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import type { EntitlementApi, Plan } from "@langwatch/entitlement-contract";
import { EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import type { NotificationService } from "@langwatch/notification-contract";
import { OrganizationApi, type PlusAddressDomainsActor } from "@langwatch/organization-contract";
import { createApp } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { UserApi } from "@langwatch/user-contract";
import { userProcessModule } from "@langwatch/user-process";
import { afterEach, describe, expect, it } from "vitest";

import { organizationProcessModule } from "../../organization.module.ts";

type Installed = Awaited<ReturnType<typeof installed>>;

/** A plan with seats to spare, so an invitation meets no seat limit. */
const roomyPlan: Plan = {
  planSource: "free",
  type: "free",
  name: "Free",
  free: true,
  maxMembers: 1_000_000,
  maxMembersLite: 1_000_000,
  maxMembersDeveloper: 0,
  maxMessagesPerMonth: 1_000_000,
  canPublish: true,
  prices: { USD: 0, EUR: 0 },
};

/** Cloud unless told otherwise, with the installation's own sign-up settings; other peers throw. */
async function installed({
  allowedDomains = [],
  adminEmails = [],
  isSaas = true,
  restrictEmailAliases = false,
}: {
  allowedDomains?: string[];
  adminEmails?: string[];
  isSaas?: boolean;
  restrictEmailAliases?: boolean;
} = {}) {
  const secrets = SecretsResolver.over(SecretsChain.start({ environment: {} }));
  const runtime = await createApp({
    role: "api",
    secrets: (owner, declared) => secrets.scopeTo(owner, declared),
  })
    .withModules([organizationProcessModule, userProcessModule])
    .withStores(memoryStores())
    .withEventing(
      new EventSourcing({
        enabled: false,
        participation: "consume",
        processStore: InMemoryProcessStore.createForTesting(),
      }),
    )
    .withObservability((observability) => observability.withLogging(createTestLogger().logger))
    .withConfig({
      organization: {
        slackApiBase: "https://slack.com/api",
        signUp: {
          mode: "open",
          allowedDomains,
          adminEmails,
          disposableEmails: "allow",
          restrictEmailAliases,
          screening: undefined,
          screeningModel: undefined,
          screeningPromptProject: undefined,
          companySeriesWindowHours: 48,
          companySeriesMinMatches: 2,
          runnerGate: true,
          slackChannelId: undefined,
        },
        publicBaseUrl: undefined,
        gateway: { internalUrl: undefined, publicUrl: undefined, legacyUrl: undefined },
        isSaas,
      },
      user: {
        publicBaseUrl: undefined,
        passkeysEnabled: false,
        mfaEnrollmentOpen: false,
        localPasswords: false,
      },
    })
    .provide({
      authz: createApiFixture<AuthzApi>({ findPermissionsBeyondCaller: async () => [] }),
      billing: createApiFixture<BillingApi>(),
      entitlement: createApiFixture<EntitlementApi>({
        getActivePlan: async () => roomyPlan,
        requestBound: async () => 100,
      }),
      identity: createApiFixture(),
      notification: createApiFixture<NotificationService>(),
      role: createApiFixture(),
      auth: createApiFixture(),
      "stored-object": createApiFixture(),
      licensing: createApiFixture<LicensingApi>({ getPlatformSsoLicence: async () => "licensed" }),
    })
    .boot();
  return {
    organizations: runtime.service(OrganizationApi),
    users: runtime.service(UserApi),
    stop: () => runtime.stop(),
  };
}

/** The error code a promise rejected with, or undefined when it resolved. */
async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  return promise.then(
    () => undefined,
    (error: unknown) => (error as { code?: string }).code,
  );
}

const operator = (nonce: string): PlusAddressDomainsActor => ({
  kind: "operator",
  userId: "user_olivia",
  nonce,
});

describe("given the organization and user modules installed on Cloud", () => {
  let app: Installed | undefined;
  const signUp = (email: string) => app!.organizations.checkSignUp({ email, hasAnyAccount: true });

  afterEach(async () => {
    await app?.stop();
    app = undefined;
  });

  describe("when kim@acme-labs.example has an account, then the domain is allowlisted", () => {
    it("refuses kim+2 as a taken inbox, then admits it once a signed change lists the domain", async () => {
      app = await installed();
      await app.users.create({ name: "Kim", email: "kim@acme-labs.example" });

      await expect(signUp("kim+2@acme-labs.example")).resolves.toEqual({
        allowed: false,
        reason: "inbox_taken",
        holderEmail: "kim@acme-labs.example",
        holderUserId: expect.any(String),
      });
      await expect(signUp("lee+2@acme-labs.example")).resolves.toEqual({
        allowed: true,
        via: "open",
      });
      await app.organizations.changePlusAddressDomains({
        change: "allow",
        domains: ["Acme-Labs.example"],
        reason: "QA team",
        by: operator("nonce-allow"),
      });

      await expect(signUp("kim+2@acme-labs.example")).resolves.toEqual({
        allowed: true,
        via: "open",
      });
      await expect(app.organizations.findPlusAddressDomains()).resolves.toMatchObject({
        enforced: true,
        domains: [{ domain: "acme-labs.example", via: "ops", reason: "QA team" }],
      });
    });
  });

  describe("when an operator's signed change arrives twice", () => {
    /** @scenario "A signed change's nonce is claimed once" */
    it("writes the first and refuses the second by its used nonce", async () => {
      app = await installed();
      const allow = () =>
        app!.organizations.changePlusAddressDomains({
          change: "allow",
          domains: ["acme-labs.example"],
          reason: null,
          by: operator("nonce-once"),
        });

      await expect(allow()).resolves.toEqual({
        change: "allow",
        changed: ["acme-labs.example"],
        unchanged: [],
      });
      await app.organizations.changePlusAddressDomains({
        change: "remove",
        domains: ["acme-labs.example"],
        reason: null,
        by: operator("nonce-remove"),
      });

      await expect(codeOf(allow())).resolves.toBe("plus_address_domain_decision_used");
      await expect(
        app.organizations.findListedPlusAddressDomains({ domains: ["acme-labs.example"] }),
      ).resolves.toEqual([]);
    });
  });

  describe("when the user module holds an account for john@gmail.com", () => {
    it("refuses a dotted spelling, naming the holder for the caller alone, and admits another", async () => {
      app = await installed();
      await app.users.create({ name: "John", email: "john@gmail.com" });

      await expect(signUp("j.ohn+x@googlemail.com")).resolves.toEqual({
        allowed: false,
        reason: "inbox_taken",
        holderEmail: "john@gmail.com",
        holderUserId: expect.any(String),
      });
      await expect(signUp("johnny@gmail.com")).resolves.toEqual({ allowed: true, via: "open" });
    });
  });

  describe("when an admin invites a plus address on an inbox an account holds", () => {
    /** @scenario "An invitation to a plus address is sent without looking the inbox up" */
    it("stores the invitation, and the sign-up rule refuses the account later", async () => {
      app = await installed();
      const {
        organization: { id: organizationId },
      } = await app.organizations.createForProvisioning({ name: "Acme" });
      await app.users.create({ name: "Kim", email: "kim@mailbox.example" });

      await app.organizations.createInvitations(
        {
          organizationId,
          validation: "strict",
          invites: [{ email: "kim+2@mailbox.example", role: "MEMBER" }],
        },
        { id: "user_admin", email: "admin@acme.example" },
      );

      const stored = await app.organizations.listPendingInvitations({ organizationId });
      expect(stored.map(({ email }) => email)).toEqual(["kim+2@mailbox.example"]);
      await expect(signUp("kim+2@mailbox.example")).resolves.toMatchObject({
        allowed: false,
        reason: "inbox_taken",
      });
    });
  });
});

describe("given the organization and user modules installed on a licensed self-hosted installation", () => {
  let app: Installed | undefined;
  const signUp = (email: string) => app!.organizations.checkSignUp({ email, hasAnyAccount: true });

  afterEach(async () => {
    await app?.stop();
    app = undefined;
  });

  describe("when SIGN_UP_RESTRICT_EMAIL_ALIASES is off, then on", () => {
    it("admits a taken inbox while the setting is off, and the Ops list says it does not apply", async () => {
      app = await installed({ isSaas: false });
      await app.users.create({ name: "Kim", email: "kim@mailbox.example" });

      await expect(signUp("kim+2@mailbox.example")).resolves.toEqual({
        allowed: true,
        via: "open",
      });
      await expect(app.organizations.findPlusAddressDomains()).resolves.toMatchObject({
        enforced: false,
      });
    });

    it("refuses a taken inbox once the setting is on", async () => {
      app = await installed({ isSaas: false, restrictEmailAliases: true });
      await app.users.create({ name: "Kim", email: "kim@mailbox.example" });

      await expect(signUp("kim+2@mailbox.example")).resolves.toMatchObject({
        allowed: false,
        reason: "inbox_taken",
      });
    });
  });
});
