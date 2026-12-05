/**
 * @vitest-environment node
 * Gmail spellings of one mailbox as the sign-up policy asks the rule (ADR-221 decision 10), over
 * a user-module double and a licence gate that answers as Cloud unless a case says otherwise.
 * @see specs/auth/sign-up-gmail-alias.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import { HandledError } from "@langwatch/handled-error";
import { type SignUpVerdict, signUpRefusalFor } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { GmailMailboxHolder, UserApi } from "@langwatch/user-contract";
import { beforeEach, describe, expect, it } from "vitest";

import { MemoryBannedEmailDomainRepository } from "../../repositories/memory/memory.banned-email-domain.repository.ts";
import { MemoryOrganizationDatabase } from "../../repositories/memory/memory.organization.database.ts";
import { MemoryPlusAddressDomainRepository } from "../../repositories/memory/memory.plus-address-domain.repository.ts";
import { MemorySignUpPolicyRepository } from "../../repositories/memory/memory.sign-up-policy.repository.ts";
import { PlusAddressPolicyService } from "../plus-address-policy.service.ts";
import { SignUpPolicyService, type SignUpPolicySettings } from "../sign-up-policy.service.ts";

/** The handled code a refused verdict reaches the person as; `admitted` when it was not. */
function refusalCode(verdict: SignUpVerdict): string {
  return verdict.allowed ? "admitted" : signUpRefusalFor({ reason: verdict.reason }).code;
}

describe("SignUpPolicyService Gmail spellings", () => {
  let memory: MemoryOrganizationDatabase;
  let settings: SignUpPolicySettings;
  /** The user module's answer per canonical mailbox; its own tests prove the spellings. */
  let held: Map<string, GmailMailboxHolder[]>;
  let lookups: string[];
  let lookupFails: boolean;
  let licence: "licensed" | "unlicensed";
  let licenceChecks: number;

  const policy = () =>
    SignUpPolicyService.create({
      settings,
      repository: MemorySignUpPolicyRepository.create({ memory }),
      bannedDomains: MemoryBannedEmailDomainRepository.create(),
      plusAddresses: PlusAddressPolicyService.create({
        allowlist: MemoryPlusAddressDomainRepository.create(),
        accounts: createApiFixture<UserApi>(
          {
            findGmailMailboxHolders: async ({ mailbox }) => {
              lookups.push(mailbox);
              if (lookupFails) throw new Error("user store unreachable");
              return held.get(mailbox) ?? [];
            },
          },
          "UserApi",
        ),
        licensing: createApiFixture<LicensingApi>(
          {
            getPlatformSsoLicence: async () => {
              licenceChecks++;
              return licence;
            },
          },
          "LicensingApi",
        ),
        allowedDomains: [],
        adminEmails: [],
      }),
      authorization: createApiFixture<AuthzApi>({}, "AuthzApi"),
      findProvenAddresses: async () => [],
    });
  const signUp = (email: string) => policy().checkSignUp({ email, hasAnyAccount: true });
  const holdsMailbox = ({ mailbox, email }: { mailbox: string; email: string }) => {
    held.set(mailbox, [...(held.get(mailbox) ?? []), { userId: `user_${email}`, email }]);
  };

  beforeEach(() => {
    memory = MemoryOrganizationDatabase.create();
    settings = { mode: "open", allowedDomains: [], adminEmails: [], refuseDisposableEmails: false };
    held = new Map();
    lookups = [];
    lookupFails = false;
    licence = "licensed";
    licenceChecks = 0;
    holdsMailbox({ mailbox: "john@gmail.com", email: "john@gmail.com" });
  });

  describe("when the address differs from an existing account only by dots", () => {
    /** @scenario "A Gmail address that differs from an existing account only by dots is refused" */
    it("refuses it as a Gmail spelling and carries the holding account's address", async () => {
      const verdict = await signUp("j.ohn@gmail.com");

      expect(verdict).toEqual({
        allowed: false,
        reason: "gmail_alias",
        holderEmail: "john@gmail.com",
      });
      expect(refusalCode(verdict)).toBe("auth_sign_up_gmail_alias");
    });
  });

  describe("when the address is on googlemail.com with capital letters", () => {
    /** @scenario "googlemail.com and capital letters are the same Gmail mailbox" */
    it("refuses it as the same Gmail mailbox", async () => {
      const verdict = await signUp("John@googlemail.com");

      expect(verdict).toEqual({
        allowed: false,
        reason: "gmail_alias",
        holderEmail: "john@gmail.com",
      });
      expect(refusalCode(verdict)).toBe("auth_sign_up_gmail_alias");
    });
  });

  describe("when the existing account is plus-tagged", () => {
    /** @scenario "An existing plus-tagged Gmail account holds its mailbox" */
    it("refuses a dotted spelling of the untagged mailbox", async () => {
      holdsMailbox({ mailbox: "anna@gmail.com", email: "anna+old@gmail.com" });

      const verdict = await signUp("an.na@gmail.com");

      expect(verdict).toEqual({
        allowed: false,
        reason: "gmail_alias",
        holderEmail: "anna+old@gmail.com",
      });
      expect(refusalCode(verdict)).toBe("auth_sign_up_gmail_alias");
    });
  });

  describe("when no account holds the Gmail mailbox", () => {
    /** @scenario "A Gmail mailbox no account holds is admitted" */
    it("looks the mailbox up and admits the address", async () => {
      await expect(signUp("john.smith@gmail.com")).resolves.toEqual({
        allowed: true,
        via: "open",
      });
      expect(lookups).toEqual(["johnsmith@gmail.com"]);
    });
  });

  describe("when the address is off Gmail", () => {
    /** @scenario "A dot stays part of the name off Gmail" */
    it("admits a dotted spelling of an existing account without a Gmail lookup", async () => {
      await expect(signUp("j.ohn@outlook.example")).resolves.toEqual({
        allowed: true,
        via: "open",
      });
      expect(lookups).toEqual([]);
      expect(licenceChecks).toBe(0);
    });
  });

  describe("when sign-up is invite-only", () => {
    it("refuses a held and a free Gmail address alike, as invite-only", async () => {
      settings = { ...settings, mode: "invite_only" };

      const heldAnswer = await signUp("j.ohn@gmail.com");

      expect(heldAnswer).toEqual({ allowed: false, reason: "invite_only" });
      await expect(signUp("john.smith@gmail.com")).resolves.toEqual(heldAnswer);
    });
  });

  describe("when SIGN_UP_ALLOWED_DOMAINS names only other domains", () => {
    it("refuses a held and a free Gmail address alike, as off the allowed domains", async () => {
      settings = { ...settings, allowedDomains: ["acme.example"] };

      const heldAnswer = await signUp("j.ohn@gmail.com");

      expect(heldAnswer).toEqual({ allowed: false, reason: "domain_not_allowed" });
      await expect(signUp("john.smith@gmail.com")).resolves.toEqual(heldAnswer);
    });
  });

  describe("when the Gmail address also carries a plus tag", () => {
    it("answers the plus-address refusal first", async () => {
      await expect(signUp("j.ohn+trial@gmail.com")).resolves.toEqual({
        allowed: false,
        reason: "plus_address",
      });
    });
  });

  describe("when the installation is self-hosted with no licence", () => {
    /** @scenario "An unlicensed self-hosted installation admits a Gmail spelling as before" */
    it("asks the licence gate and admits the spelling without a lookup", async () => {
      licence = "unlicensed";

      await expect(signUp("j.ohn@gmail.com")).resolves.toEqual({ allowed: true, via: "open" });
      expect(licenceChecks).toBe(1);
      expect(lookups).toEqual([]);
    });
  });

  describe("when the account lookup cannot be read", () => {
    /** @scenario "A sign-up fails as an unknown error when the Gmail lookup cannot be read" */
    it("fails with the store's own error, never an admission", async () => {
      lookupFails = true;

      const failure = await signUp("j.ohn@gmail.com").then(
        () => null,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(Error);
      expect(HandledError.isHandled(failure)).toBe(false);
    });
  });
});
