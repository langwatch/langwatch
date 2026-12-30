/**
 * The `before` request hook `createAuthOptions` wires (ADR-027 gate site #3,
 * ADR-117 §4) — which BetterAuth routes the platform SSO license gate refuses,
 * and which paths never even ask because the gate cannot change their answer.
 */
import type {
  AdoptionRetirement,
  SignInMethod,
  SignInMethodPolicy,
} from "@langwatch/identity-contract";
import { nowInstant } from "@langwatch/time";
import { memoryAdapter } from "better-auth/adapters/memory";
import { APIError } from "better-auth/api";
import { describe, expect, it, vi } from "vitest";

import type {
  BetterAuthFederation,
  BetterAuthIdentityCeremonies,
  BetterAuthAccountPin,
} from "../../channels/better-auth.channel.ts";
import {
  createAuthOptions,
  type BetterAuthDeploymentConfiguration,
} from "../../channels/http/http.better-auth.channel.ts";
import { CredentialSessionGuard } from "../../channels/http/http.credential-session-guard.channel.ts";
import type { SignInRouterShadow } from "../../channels/http/http.sign-in-router-shadow.channel.ts";
import { signInSecurityFixture } from "../../services/__tests__/sign-in-security.fixture.ts";
import { CredentialSignInPolicyService } from "../../services/credential-sign-in-policy.service.ts";

const PASSWORD: SignInMethod = { id: "password", kind: "password", connectionId: null };
const OKTA: SignInMethod = { id: "okta", kind: "federated", connectionId: "org_acme" };

class StubFederation implements BetterAuthFederation {
  federationCapableValue = true;
  policy: SignInMethodPolicy = {
    defaultMethods: [PASSWORD],
    localMethods: [PASSWORD],
    federationLicensed: false,
    selfHosted: true,
  };
  resolvePolicy = vi.fn(async () => this.policy);

  federationCapable(): boolean {
    return this.federationCapableValue;
  }
  resolveSignInMethodPolicy(): Promise<SignInMethodPolicy> {
    return this.resolvePolicy();
  }
  platformSsoAllowed(): Promise<boolean> {
    return Promise.reject(new Error("unused"));
  }
}

class StubShadow implements SignInRouterShadow {
  mode() {
    return "off" as const;
  }
  route(): never {
    throw new Error("unused");
  }
  resolveAuthProvider(): never {
    throw new Error("unused");
  }
}

class StubIdentity implements BetterAuthIdentityCeremonies {
  beforeUserDelete(): Promise<void> {
    return Promise.reject(new Error("unused"));
  }
  createAccountIdentifier(): Promise<BetterAuthAccountPin> {
    return Promise.reject(new Error("unused"));
  }
  beforeAccountDelete(): Promise<void> {
    return Promise.reject(new Error("unused"));
  }
  retireWaysInAfterAdoption(): Promise<AdoptionRetirement> {
    return Promise.reject(new Error("unused"));
  }
  verifyProvedAddressAfterAdoption(): Promise<void> {
    return Promise.reject(new Error("unused"));
  }
}

const deployment: BetterAuthDeploymentConfiguration = {
  baseUrl: "https://app.test",
  secret: "test-secret",
  emailPasswordEnabled: true,
  mfaEnrollmentOpen: false,
  passkeysEnabled: false,
  passkeyHandleSecret: "test-passkey-secret",
  socialProviders: {},
  genericOAuthConfigs: [],
  trustedIdpOrigins: undefined,
  idpSimulatorUrl: undefined,
  isProduction: false,
};

function buildOptions(
  federation: StubFederation,
  findGoverningConnections: (input: {
    email: string;
  }) => Promise<readonly { connectionId: string; methodId: string }[]> = async () => [],
) {
  return createAuthOptions({
    repo: {} as never,
    deployment,
    storage: memoryAdapter({}),
    federation,
    identity: new StubIdentity(),
    shadow: new StubShadow(),
    hooks: {} as never,
    sessionClaims: {} as never,
    ssoIssuers: { issuersForRequest: async () => [] },
    /** No organization has set a threshold, so nothing is ever locked out. */
    signInLockout: signInSecurityFixture({ now: nowInstant }).lockout,
    findGoverningConnections,
    offeredSocialMethodIds: async () => [],
    signUpPolicy: {
      checkSignUp: async () => ({ allowed: true, via: "open" }),
      recordSignUpRefusal: async () => undefined,
      screenSignUp: async () => ({ outcome: "off" }),
      linkSignUpScreening: async () => undefined,
      linkSignUpAccount: async () => undefined,
    },
    credentialGuard: CredentialSessionGuard.create(
      CredentialSignInPolicyService.create({
        routing: null,
        connections: { getOrganization: async () => ({ organizationId: "org-absent" }) },
        recovery: { findGrants: async () => [] },
      }),
    ),
  });
}

function buildHook(
  federation: StubFederation,
  findGoverningConnections: (input: {
    email: string;
  }) => Promise<readonly { connectionId: string; methodId: string }[]> = async () => [],
) {
  const authOptions = buildOptions(federation, findGoverningConnections);
  const before = authOptions.hooks?.before;
  if (!before) throw new Error("createAuthOptions did not wire a `before` hook");
  return (path: string, body: unknown = {}) =>
    before({ request: { url: `https://app.test${path}` }, body } as never);
}

describe("the SSO license-gate request hook", () => {
  describe("given an unlicensed deployment with an enterprise IdP configured", () => {
    /** @scenario "SSO sign-in routes are refused while the deployment is unlicensed" */
    it("refuses SSO initiation and the legacy callback paths", async () => {
      const federation = new StubFederation();
      federation.policy = { ...federation.policy, federationLicensed: false };
      const run = buildHook(federation);

      await expect(run("/api/auth/sign-in/social")).rejects.toThrow(APIError);
      await expect(run("/api/auth/callback/auth0")).rejects.toThrow(APIError);
    });
  });

  describe("given a genuinely licensed deployment whose configured IdP this build cannot mount", () => {
    /** @scenario "The form a misconfigured deployment offers actually accepts a sign-in" */
    it("accepts the email/password form instead of refusing it as identity-provider managed", async () => {
      const federation = new StubFederation();
      federation.policy = {
        defaultMethods: [PASSWORD],
        localMethods: [PASSWORD],
        federationLicensed: true,
        selfHosted: true,
      };
      const run = buildHook(federation);

      await expect(run("/api/auth/sign-in/email", { email: "a@b.com" })).resolves.toBeUndefined();
    });
  });

  describe("given a deployment whose identity provider mounted successfully", () => {
    /** @scenario "A deployment that really does federate still refuses password accounts" */
    it("refuses the email/password form because the identity provider owns the password", async () => {
      const federation = new StubFederation();
      federation.policy = {
        defaultMethods: [OKTA],
        localMethods: [PASSWORD],
        federationLicensed: true,
        selfHosted: true,
      };
      const run = buildHook(federation);

      await expect(run("/api/auth/sign-in/email", { email: "a@b.com" })).rejects.toThrow(APIError);
    });
  });

  describe("given an enterprise IdP is configured", () => {
    /** @scenario "No password can be attached to an SSO account without inbox proof" */
    it("refuses a direct password-mutation attempt regardless of license state", async () => {
      for (const licensed of [true, false]) {
        const federation = new StubFederation();
        federation.policy = { ...federation.policy, federationLicensed: licensed };
        const run = buildHook(federation);

        await expect(run("/api/auth/change-password")).rejects.toThrow(APIError);
        expect(federation.resolvePolicy).not.toHaveBeenCalled();
      }
    });
  });

  describe("given a request to better-auth's own raw sign-up route", () => {
    /** @scenario "Raw password sign-up cannot bypass confirmed registration" */
    it("refuses with 404 before any license or gate state is read, even in plain email mode", async () => {
      const federation = new StubFederation();
      federation.federationCapableValue = false;
      const run = buildHook(federation);

      await expect(
        run("/api/auth/sign-up/email", { email: "a@b.com", password: "x" }),
      ).rejects.toThrow(APIError);
      expect(federation.resolvePolicy).not.toHaveBeenCalled();
    });

    it("still refuses on a federation-capable deployment", async () => {
      const federation = new StubFederation();
      federation.federationCapableValue = true;
      const run = buildHook(federation);

      await expect(
        run("/api/auth/sign-up/email", { email: "a@b.com", password: "x" }),
      ).rejects.toThrow(APIError);
      expect(federation.resolvePolicy).not.toHaveBeenCalled();
    });

    it("closes a trailing-slash variant the same way", async () => {
      const federation = new StubFederation();
      const run = buildHook(federation);

      await expect(
        run("/api/auth/sign-up/email/", { email: "a@b.com", password: "x" }),
      ).rejects.toThrow(APIError);
    });

    it("leaves sign-in by email untouched", async () => {
      const federation = new StubFederation();
      federation.federationCapableValue = false;
      const run = buildHook(federation);

      await expect(
        run("/api/auth/sign-in/email", { email: "a@b.com", password: "x" }),
      ).resolves.toBeUndefined();
    });
  });

  describe("given a signed-in user's browser reading its own session", () => {
    /** @scenario "Existing sessions keep working across a gate change" */
    it("answers without consulting the license gate at all", async () => {
      const federation = new StubFederation();
      const run = buildHook(federation);

      await expect(run("/api/auth/get-session")).resolves.toBeUndefined();
      expect(federation.resolvePolicy).not.toHaveBeenCalled();
    });

    /** @scenario "A slow licensing store does not hold up signed-in users" */
    it("does not wait on the licensing store even when it never answers", async () => {
      const federation = new StubFederation();
      federation.resolvePolicy.mockImplementation(() => new Promise(() => {}));
      const run = buildHook(federation);

      await expect(run("/api/auth/sign-out")).resolves.toBeUndefined();
      expect(federation.resolvePolicy).not.toHaveBeenCalled();
    });
  });
});

describe("a deployment that issues its own passwords beside its provider (D09)", () => {
  const OKTA_INSTANCE: SignInMethod = { id: "okta", kind: "federated", connectionId: null };

  describe("given its offered methods include a password and a federated method", () => {
    /** @scenario "The credential routes answer on a deployment that offers a password" */
    it("lets a credential sign-in through rather than refusing it as provider-managed", async () => {
      const federation = new StubFederation();
      federation.policy = {
        defaultMethods: [OKTA_INSTANCE, PASSWORD],
        localMethods: [PASSWORD],
        federationLicensed: true,
        selfHosted: false,
      };

      await expect(
        buildHook(federation)("/api/auth/sign-in/email", { email: "sam@home.net" }),
      ).resolves.toBeUndefined();
    });

    /** @scenario "The credential routes answer on a deployment that offers a password" */
    it("still refuses it where only federated methods are offered", async () => {
      const federation = new StubFederation();
      federation.policy = {
        defaultMethods: [OKTA_INSTANCE],
        localMethods: [PASSWORD],
        federationLicensed: true,
        selfHosted: false,
      };

      await expect(
        buildHook(federation)("/api/auth/sign-in/email", { email: "sam@home.net" }),
      ).rejects.toMatchObject({ body: { code: "EMAIL_PASSWORD_DISABLED" } });
    });
  });

  describe("given an address its organization routes through its own identity provider", () => {
    const governed = async ({ email }: { email: string }) =>
      email.endsWith("@acme.com") ? [{ connectionId: "ssoc_acme", methodId: "ssoc_acme" }] : [];

    /** @scenario "An organization's own connection still refuses a local password" */
    /** @scenario "A recovery grant cannot start a password reset for an SSO governed address" */
    it.each([false, true])(
      "refuses a password reset for that address and lets an ordinary one through (federation %s)",
      async (federationCapable) => {
        const federation = new StubFederation();
        federation.federationCapableValue = federationCapable;
        const run = buildHook(federation, governed);

        await expect(
          run("/api/auth/request-password-reset", { email: "jo@acme.com" }),
        ).rejects.toMatchObject({ body: { code: "EMAIL_PASSWORD_DISABLED" } });
        await expect(
          run("/api/auth/request-password-reset", { email: "sam@home.net" }),
        ).resolves.toBeUndefined();
      },
    );

    /** @scenario "An organization's own connection still refuses a local password" */
    it("allows an address-less reset, which carries a token and no email", async () => {
      const federation = new StubFederation();
      federation.federationCapableValue = false;
      const lookup = vi.fn(async () => [{ connectionId: "ssoc_acme", methodId: "ssoc_acme" }]);

      await expect(
        buildHook(federation, lookup)("/api/auth/reset-password", { token: "t", newPassword: "x" }),
      ).resolves.toBeUndefined();
      expect(lookup).not.toHaveBeenCalled();
    });
  });
});

describe("given Redis is the secondary storage", () => {
  describe("when a SAML assertion reserves its replay slot", () => {
    it("writes the reservation to the primary database, where a replay is refused", () => {
      expect(buildOptions(new StubFederation()).verification?.storeInDatabase).toBe(true);
    });
  });
});
