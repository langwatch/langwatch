/**
 * @vitest-environment node
 * @see specs/identity/signin-router.feature
 * @see specs/auth/sign-up-disposable-email.feature
 * @see specs/auth/sign-up-gmail-alias.feature
 */
import type { RoutingDecision, SignInMethod } from "@langwatch/identity-contract";
import { describe, expect, it } from "vitest";

import { SignUpEnrollmentService } from "../sign-up-enrollment.service.ts";

const PASSWORD: SignInMethod = { id: "password", kind: "password", connectionId: null };
const PASSKEY: SignInMethod = { id: "passkey", kind: "passkey", connectionId: null };
const OKTA: SignInMethod = { id: "okta", kind: "federated", connectionId: "conn_acme" };

function enrollment({
  decision,
  proofHolds = true,
  unconfirmedProofHolds = false,
  taken = false,
  defaults = [PASSWORD, PASSKEY],
  passwordAllowed = true,
  signUpRefused = false,
}: {
  decision: RoutingDecision;
  proofHolds?: boolean;
  unconfirmedProofHolds?: boolean;
  taken?: boolean;
  defaults?: readonly SignInMethod[];
  passwordAllowed?: boolean;
  /** `true` refuses as invite-only; a reason refuses with that reason. */
  signUpRefused?: boolean | "disposable_email" | "plus_address" | "gmail_alias";
}) {
  const asked: { routed: (string | null)[]; takenFor: string[]; policyFor: string[] } = {
    routed: [],
    takenFor: [],
    policyFor: [],
  };
  const service = SignUpEnrollmentService.create({
    validateAddressProof: async () => proofHolds,
    validateUnconfirmedAddressProof: async () => unconfirmedProofHolds,
    route: async ({ identifier }) => {
      asked.routed.push(identifier);
      return decision;
    },
    addressIsTaken: async ({ email }) => {
      asked.takenFor.push(email);
      return taken;
    },
    resolveDefaultMethods: async () => defaults,
    passwordIsAllowed: async () => passwordAllowed,
    checkSignUp: async ({ email }) => {
      asked.policyFor.push(email);
      if (signUpRefused === "gmail_alias") {
        return { allowed: false, reason: signUpRefused, holderEmail: "john@gmail.com" };
      }
      if (signUpRefused === "disposable_email" || signUpRefused === "plus_address") {
        return { allowed: false, reason: signUpRefused };
      }
      return signUpRefused
        ? { allowed: false, reason: "invite_only" }
        : { allowed: true, via: "open" };
    },
  });

  return { service, asked };
}

const UNKNOWN: RoutingDecision = {
  outcome: "route_to_signup",
  methodSet: [],
  reasonCode: "no_domain_match",
};

describe("SignUpEnrollmentService", () => {
  describe("when the proof does not hold for the address", () => {
    it("refuses by code before routing anything", async () => {
      const { service, asked } = enrollment({ decision: UNKNOWN, proofHolds: false });

      await expect(
        service.getEnrollment({ email: "sam@example.com", addressProof: "stale" }),
      ).rejects.toMatchObject({ code: "auth_no_address_to_confirm" });
      expect(asked.routed).toEqual([]);
    });
  });

  describe("when the installation's sign-up policy refuses the address", () => {
    it("refuses a proven new address by code", async () => {
      const { service } = enrollment({ decision: UNKNOWN, signUpRefused: true });

      await expect(
        service.getEnrollment({ email: "stranger@example.com", addressProof: "proof" }),
      ).rejects.toMatchObject({ code: "auth_sign_up_restricted" });
    });

    it("does not ask the policy for a caller holding no valid proof", async () => {
      const { service, asked } = enrollment({
        decision: UNKNOWN,
        proofHolds: false,
        signUpRefused: true,
      });

      await expect(
        service.getEnrollment({ email: "stranger@example.com", addressProof: "stale" }),
      ).rejects.toMatchObject({ code: "auth_no_address_to_confirm" });
      expect(asked.policyFor).toEqual([]);
    });

    it("sends an address that already has an account to log in instead", async () => {
      const { service, asked } = enrollment({
        decision: UNKNOWN,
        taken: true,
        signUpRefused: true,
      });

      await expect(
        service.getEnrollment({ email: "sam@example.com", addressProof: "proof" }),
      ).resolves.toMatchObject({ outcome: "existing_account" });
      expect(asked.policyFor).toEqual([]);
    });
  });

  describe("when the sign-up policy would refuse the address as a disposable one", () => {
    it("refuses a proven new address by the disposable code", async () => {
      const { service } = enrollment({ decision: UNKNOWN, signUpRefused: "disposable_email" });

      await expect(
        service.getEnrollment({ email: "sam@mailinator.com", addressProof: "proof" }),
      ).rejects.toMatchObject({ code: "auth_sign_up_disposable_email" });
    });

    /** @scenario "An existing account on a disposable domain is sent to sign in" */
    it("sends an address that already has an account to sign in, without asking the policy", async () => {
      const { service, asked } = enrollment({
        decision: UNKNOWN,
        taken: true,
        signUpRefused: "disposable_email",
      });

      await expect(
        service.getEnrollment({ email: "sam@mailinator.com", addressProof: "proof" }),
      ).resolves.toMatchObject({ outcome: "existing_account" });
      expect(asked.policyFor).toEqual([]);
    });
  });

  describe("when the sign-up policy would refuse the address as a plus address", () => {
    /** @scenario "Enrolment refuses a plus address before offering a sign-in method" */
    it("refuses a proven new address by the plus-address code", async () => {
      const { service } = enrollment({ decision: UNKNOWN, signUpRefused: "plus_address" });

      await expect(
        service.getEnrollment({ email: "sam+trial@mailbox.example", addressProof: "proof" }),
      ).rejects.toMatchObject({ code: "auth_sign_up_plus_address" });
    });

    /** @scenario "An existing account with a plus address keeps signing in" */
    it("answers that the account exists without asking the policy", async () => {
      const { service, asked } = enrollment({
        decision: UNKNOWN,
        taken: true,
        signUpRefused: "plus_address",
      });

      await expect(
        service.getEnrollment({ email: "sam+old@mailbox.example", addressProof: "proof" }),
      ).resolves.toMatchObject({ outcome: "existing_account" });
      expect(asked.policyFor).toEqual([]);
    });

    /** @scenario "The exact address of an existing account keeps signing in" */
    it("answers that a Gmail account exists at its exact address without asking the policy", async () => {
      const { service, asked } = enrollment({
        decision: UNKNOWN,
        taken: true,
        signUpRefused: "gmail_alias",
      });

      await expect(
        service.getEnrollment({ email: "john@gmail.com", addressProof: "proof" }),
      ).resolves.toMatchObject({ outcome: "existing_account" });
      expect(asked.policyFor).toEqual([]);
    });
  });

  describe("when only an unconfirmed proof holds, where the installation cannot send email", () => {
    /** @scenario "An installation that cannot send email signs up with a password and leaves the address unconfirmed" */
    it("offers the default methods without the passkey", async () => {
      const { service } = enrollment({
        decision: UNKNOWN,
        proofHolds: false,
        unconfirmedProofHolds: true,
      });

      await expect(
        service.getEnrollment({ email: "sam@example.com", addressProof: "unconfirmed" }),
      ).resolves.toEqual({
        outcome: "enroll",
        methodSet: [PASSWORD],
        reasonCode: "no_domain_match",
      });
    });
  });

  describe("when an unknown address outside any managed domain proves itself", () => {
    /** @scenario "Sign-up offers a password where the deployment issues its own" */
    it("offers the deployment's default methods", async () => {
      const { service } = enrollment({ decision: UNKNOWN });

      await expect(
        service.getEnrollment({ email: "sam@example.com", addressProof: "proof" }),
      ).resolves.toEqual({
        outcome: "enroll",
        methodSet: [PASSWORD, PASSKEY],
        reasonCode: "no_domain_match",
      });
    });

    it("drops the password where the deployment offers none", async () => {
      const { service } = enrollment({ decision: UNKNOWN, passwordAllowed: false });

      await expect(
        service.getEnrollment({ email: "sam@example.com", addressProof: "proof" }),
      ).resolves.toMatchObject({ outcome: "enroll", methodSet: [PASSKEY] });
    });

    it("is unavailable when nothing is left to enrol", async () => {
      const { service } = enrollment({
        decision: UNKNOWN,
        defaults: [PASSWORD],
        passwordAllowed: false,
      });

      await expect(
        service.getEnrollment({ email: "sam@example.com", addressProof: "proof" }),
      ).resolves.toEqual({ outcome: "unavailable", methodSet: [], reasonCode: "no_domain_match" });
    });
  });

  describe("when the domain is governed by a connection", () => {
    /** @scenario "Sign-up offers a password where the deployment issues its own" */
    it("hands the address to that connection", async () => {
      const { service } = enrollment({
        decision: {
          outcome: "redirect_to_connection",
          connectionId: "conn_acme",
          methodSet: [OKTA],
          reasonCode: "domain_routed",
        },
      });

      await expect(
        service.getEnrollment({ email: "sam@acme.com", addressProof: "proof" }),
      ).resolves.toEqual({ outcome: "redirect", methodSet: [OKTA], reasonCode: "domain_routed" });
    });

    it("refuses enrollment while the connection is suspended", async () => {
      const { service } = enrollment({
        decision: { outcome: "method_picker", methodSet: [], reasonCode: "connection_suspended" },
      });

      await expect(
        service.getEnrollment({ email: "sam@acme.com", addressProof: "proof" }),
      ).resolves.toEqual({
        outcome: "unavailable",
        methodSet: [],
        reasonCode: "connection_suspended",
      });
    });
  });

  describe("when the address already holds an account", () => {
    it("does not adopt it into a new enrollment, asking by the normalised address", async () => {
      const { service, asked } = enrollment({ decision: UNKNOWN, taken: true });

      await expect(
        service.getEnrollment({ email: " Sam@Example.com ", addressProof: "proof" }),
      ).resolves.toEqual({
        outcome: "existing_account",
        methodSet: [],
        reasonCode: "account_methods",
      });
      expect(asked.takenFor).toEqual(["sam@example.com"]);
    });
  });
  describe("when a passkey ceremony asks whether the address still enrols here", () => {
    const ROUTED: RoutingDecision = {
      outcome: "redirect_to_connection",
      connectionId: "conn_acme",
      methodSet: [OKTA],
      reasonCode: "domain_routed",
    };

    /** @scenario "An address that gained a single sign-on route after its proof is refused without spending anything" */
    it("answers no for an address its organization's connection now governs", async () => {
      const { service, asked } = enrollment({ decision: ROUTED, proofHolds: false });

      await expect(
        service.enrolsLocally({ email: "sam@acme.com", method: "passkey" }),
      ).resolves.toBe(false);
      expect(asked.policyFor).toEqual([]);
    });

    it("answers no where the offered methods hold no passkey", async () => {
      const { service } = enrollment({ decision: UNKNOWN, defaults: [PASSWORD] });

      await expect(
        service.enrolsLocally({ email: "sam@example.com", method: "passkey" }),
      ).resolves.toBe(false);
    });

    it("answers yes for a new address offered a passkey, leaving a taken one to the caller", async () => {
      await expect(
        enrollment({ decision: UNKNOWN }).service.enrolsLocally({
          email: "sam@example.com",
          method: "passkey",
        }),
      ).resolves.toBe(true);
      await expect(
        enrollment({ decision: UNKNOWN, taken: true }).service.enrolsLocally({
          email: "sam@example.com",
          method: "passkey",
        }),
      ).resolves.toBe(true);
    });
  });
});
