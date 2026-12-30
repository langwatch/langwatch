import {
  type RoutableConnection,
  type SignInMethod,
  SignInMethodPolicyService,
} from "@langwatch/identity-contract";
import { describe, expect, it } from "vitest";

import { MemoryLegacySsoOrganizationRepository } from "../../../../repositories/memory/memory.legacy-sso-organization.repository.ts";
import { SignInRouterService } from "../../../signin/services/signin-router.service.ts";
import { LegacySsoDomainRoutingService } from "../legacy-sso-domain-routing.service.ts";

const PASSWORD: SignInMethod = { id: "password", kind: "password", connectionId: null };
const AUTH0: SignInMethod = { id: "auth0", kind: "federated", connectionId: null };

const PROJECTED: RoutableConnection = {
  connectionId: "conn_acme",
  method: { id: "okta", kind: "federated", connectionId: "conn_acme" },
  state: "ACTIVE",
  configured: true,
  allowsJit: true,
};

function build({ projected }: { projected: RoutableConnection | null }) {
  const legacy = LegacySsoDomainRoutingService.create({
    organizations: MemoryLegacySsoOrganizationRepository.create([
      { id: "org_acme", name: "Acme", ssoDomain: "acme.com", ssoProvider: "waad|acme" },
    ]),
    mountedMethods: async () => [AUTH0],
  });
  return SignInRouterService.create({
    domains: {
      findConnectionsForDomain: async () => (projected ? [projected] : []),
      findActiveConnections: async () => [],
    },
    legacy,
    policy: {
      resolvePolicy: async () => ({
        defaultMethods: [PASSWORD],
        localMethods: [PASSWORD],
        federationLicensed: true,
        selfHosted: false,
      }),
    },
    breakGlass: { allow: async () => true },
    accounts: { findAccountMethods: async () => null },
    recorder: { decided: () => undefined },
  });
}

/** A licensed self-hosted deployment naming Claude, with Google mounted beside it. */
function buildNamingClaude({ heldBack }: { heldBack: boolean }) {
  const policy = SignInMethodPolicyService.create({
    resolveAuthProvider: async () => "claude",
    federationLicensed: async () => true,
    offersPasskeys: () => false,
    issuesOwnPasswords: () => true,
    selfHosted: () => true,
    offeredSocialMethodIds: async () => (heldBack ? ["google"] : ["google", "claude"]),
    heldBackSocialMethodIds: async () => (heldBack ? ["claude"] : []),
  });
  return SignInRouterService.create({
    domains: {
      findConnectionsForDomain: async () => [],
      findActiveConnections: async () => [],
    },
    legacy: LegacySsoDomainRoutingService.create({
      organizations: MemoryLegacySsoOrganizationRepository.create([
        { id: "org_acme", name: "Acme", ssoDomain: "acme.com", ssoProvider: "claude" },
      ]),
      mountedMethods: () => policy.findDialableMethods(),
    }),
    policy,
    breakGlass: { allow: async () => true },
    accounts: { findAccountMethods: async () => null },
    recorder: { decided: () => undefined },
  });
}

describe("LegacySsoDomainRoutingService behind the sign-in router", () => {
  describe("when the deployment names a Claude its release flag holds back", () => {
    /** @scenario "With the flag off, neither the sign-in nor the sign-up rail offers Claude" */
    it("shows the picker with the other providers, and never dials Claude", async () => {
      const router = buildNamingClaude({ heldBack: true });

      expect(await router.route({ identifier: null })).toMatchObject({
        outcome: "method_picker",
        methodSet: [{ id: "google" }, { id: "password" }],
      });
      expect(await router.route({ identifier: "sam@acme.com" })).toMatchObject({
        outcome: "method_picker",
        reasonCode: "method_not_configured",
        methodSet: [{ id: "password" }],
      });
    });

    /** @scenario "With the flag off, neither the sign-in nor the sign-up rail offers Claude" */
    it("dials Claude as the sole connection again once the flag is on", async () => {
      const router = buildNamingClaude({ heldBack: false });

      expect(await router.route({ identifier: null })).toMatchObject({
        outcome: "redirect_to_connection",
        connectionId: "env:claude",
        reasonCode: "sole_active_connection",
      });
    });
  });

  describe("when no projected connection holds the domain", () => {
    /** @scenario A connection carried over from an earlier configuration keeps routing */
    it("routes through the organization's legacy columns", async () => {
      const decision = await build({ projected: null }).route({ identifier: "sam@acme.com" });

      expect(decision).toMatchObject({
        outcome: "redirect_to_connection",
        connectionId: "org:org_acme",
        reasonCode: "domain_routed",
      });
    });
  });

  describe("when a projected connection holds the domain", () => {
    it("routes through the projected connection, not the legacy columns", async () => {
      const decision = await build({ projected: PROJECTED }).route({
        identifier: "sam@acme.com",
      });

      expect(decision).toMatchObject({
        outcome: "redirect_to_connection",
        connectionId: "conn_acme",
      });
    });
  });

  describe("when the domain belongs to no organization", () => {
    it("finds no legacy connection", async () => {
      const legacy = LegacySsoDomainRoutingService.create({
        organizations: MemoryLegacySsoOrganizationRepository.create(),
        mountedMethods: async () => [AUTH0],
      });

      expect(await legacy.findLegacyConnectionForDomain({ domain: "other.com" })).toBeNull();
    });
  });
});
