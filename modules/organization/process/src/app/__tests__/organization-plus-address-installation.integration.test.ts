/**
 * @vitest-environment node
 * The plus-address and Gmail rule through the installed organization and user modules over their
 * memory stores (ADR-221): only licensing, a peer, is a fixture.
 * @see specs/auth/sign-up-plus-address.feature
 * @see specs/auth/sign-up-gmail-alias.feature
 * @see modules/organization/specs/plus-address-domains.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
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

/** Cloud, with the installation's own sign-up settings; every other peer throws when touched. */
async function installed({
  allowedDomains = [],
  adminEmails = [],
}: { allowedDomains?: string[]; adminEmails?: string[] } = {}) {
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
        signUp: { mode: "open", allowedDomains, adminEmails, disposableEmails: "allow" },
        publicBaseUrl: undefined,
        isSaas: true,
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
      entitlement: createApiFixture<EntitlementApi>({ requestBound: async () => 100 }),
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

  afterEach(async () => {
    await app?.stop();
    app = undefined;
  });

  describe("when a plus address signs up off the allowlist, then its domain is allowed", () => {
    /** @scenario "A plus address on an allowlisted domain is admitted" */
    it("refuses it, then admits it once an operator's signed change lists the domain", async () => {
      app = await installed();
      const signUp = () =>
        app!.organizations.checkSignUp({ email: "kim+2@acme-labs.example", hasAnyAccount: true });

      await expect(signUp()).resolves.toEqual({ allowed: false, reason: "plus_address" });
      await app.organizations.changePlusAddressDomains({
        change: "allow",
        domains: ["Acme-Labs.example"],
        reason: "QA team",
        by: operator("nonce-allow"),
      });

      await expect(signUp()).resolves.toEqual({ allowed: true, via: "open" });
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
    /** @scenario "A Gmail address that differs from an existing account only by dots is refused" */
    it("refuses a dotted spelling at sign-up, naming the holder for the caller alone", async () => {
      app = await installed();
      await app.users.create({ name: "John", email: "john@gmail.com" });

      await expect(
        app.organizations.checkSignUp({ email: "j.ohn@gmail.com", hasAnyAccount: true }),
      ).resolves.toEqual({ allowed: false, reason: "gmail_alias", holderEmail: "john@gmail.com" });
      await expect(
        app.organizations.checkSignUp({ email: "johnny@gmail.com", hasAnyAccount: true }),
      ).resolves.toEqual({ allowed: true, via: "open" });
    });

    /** @scenario "SCIM provisioning does not ask the Gmail rule" */
    it("admits that spelling on the plus-address check SCIM asks", async () => {
      app = await installed();
      await app.users.create({ name: "John", email: "john@gmail.com" });

      await expect(
        app.organizations.checkPlusAddressSignUp({ email: "j.ohn@gmail.com" }),
      ).resolves.toEqual({ allowed: true, via: "not_plus" });
    });
  });

  describe("when an admin invites a plus address off the allowlist that has an account", () => {
    /** @scenario "An invitation to a plus address off the allowlist is refused even when it has an account" */
    it("refuses it by the domain alone", async () => {
      app = await installed();
      const {
        organization: { id: organizationId },
      } = await app.organizations.createForProvisioning({ name: "Acme" });
      await app.users.create({ name: "Kim", email: "kim+2@mailbox.example" });
      const invite = (email: string) =>
        app!.organizations.createInvitations(
          { organizationId, validation: "strict", invites: [{ email, role: "MEMBER" }] },
          { id: "user_admin", email: "admin@acme.example" },
        );

      await expect(codeOf(invite("kim+2@mailbox.example"))).resolves.toBe(
        "invite_plus_address_refused",
      );
      await expect(codeOf(invite("lee+2@mailbox.example"))).resolves.toBe(
        "invite_plus_address_refused",
      );
    });
  });

  describe("when ADMIN_EMAILS and SIGN_UP_ALLOWED_DOMAINS name addresses and domains", () => {
    /** @scenario "SCIM provisioning admits an exact address in ADMIN_EMAILS" */
    it("admits the exact admin address and a plus address on a Unicode domain's ASCII form", async () => {
      app = await installed({
        allowedDomains: ["bücher.example"],
        adminEmails: ["owner+root@acme.example"],
      });
      const check = (email: string) => app!.organizations.checkPlusAddressSignUp({ email });

      await expect(check("owner+root@acme.example")).resolves.toEqual({
        allowed: true,
        via: "allowlisted",
      });
      await expect(check("owner+other@acme.example")).resolves.toEqual({
        allowed: false,
        reason: "plus_address",
        domain: "acme.example",
      });
      await expect(check("reader+tag@xn--bcher-kva.example")).resolves.toEqual({
        allowed: true,
        via: "allowlisted",
      });
    });
  });
});
