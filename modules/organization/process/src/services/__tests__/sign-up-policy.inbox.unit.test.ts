/**
 * @vitest-environment node
 * One account per inbox as the sign-up policy asks the rule (ADR-221), over a user-module double
 * that answers the accounts stored under an inbox. On Cloud unless a case says otherwise.
 * @see specs/auth/sign-up-one-account-per-inbox.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import { HandledError } from "@langwatch/handled-error";
import { inboxOf, type SignUpVerdict, signUpRefusalFor } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";
import { beforeEach, describe, expect, it } from "vitest";

import { MemoryBannedEmailDomainRepository } from "../../repositories/memory/memory.banned-email-domain.repository.ts";
import { MemoryOrganizationDatabase } from "../../repositories/memory/memory.organization.database.ts";
import { MemoryPlusAddressDomainRepository } from "../../repositories/memory/memory.plus-address-domain.repository.ts";
import { MemorySignUpPolicyRepository } from "../../repositories/memory/memory.sign-up-policy.repository.ts";
import { PlusAddressPolicyService } from "../plus-address-policy.service.ts";
import { SignUpPolicyService, type SignUpPolicySettings } from "../sign-up-policy.service.ts";

function refusalCode(verdict: SignUpVerdict): string {
  return verdict.allowed ? "admitted" : signUpRefusalFor({ reason: verdict.reason }).code;
}

describe("SignUpPolicyService one account per inbox", () => {
  let settings: SignUpPolicySettings;
  let stored: string[];
  let lookups: string[];
  let lookupFails: boolean;
  let licence: "licensed" | "unlicensed" | "unreadable";
  let licenceChecks: number;
  let isSaas: boolean;
  let restrictEmailAliases: boolean;
  let allowlist: MemoryPlusAddressDomainRepository;
  let ruleAllowedDomains: string[];
  let ruleAdminEmails: string[];

  const policy = () =>
    SignUpPolicyService.create({
      settings,
      repository: MemorySignUpPolicyRepository.create({
        memory: MemoryOrganizationDatabase.create(),
      }),
      bannedDomains: MemoryBannedEmailDomainRepository.create(),
      plusAddresses: PlusAddressPolicyService.create({
        allowlist,
        accounts: createApiFixture<UserApi>(
          {
            findInboxHolders: async ({ inbox }) => {
              lookups.push(inbox);
              if (lookupFails) throw new Error("user store unreachable");
              return stored
                .filter((email) => {
                  const held = inboxOf({ email });
                  return held.kind === "inbox" && held.inbox === inbox;
                })
                .map((email) => ({ userId: `user_${email}`, email, createdBy: null }));
            },
          },
          "UserApi",
        ),
        isSaas,
        restrictEmailAliases,
        licensing: createApiFixture<LicensingApi>(
          {
            getPlatformSsoLicence: async () => {
              licenceChecks++;
              if (licence === "unreadable") throw new Error("licence store unreachable");
              return licence;
            },
          },
          "LicensingApi",
        ),
        allowedDomains: ruleAllowedDomains,
        adminEmails: ruleAdminEmails,
      }),
      authorization: createApiFixture<AuthzApi>({}, "AuthzApi"),
      findProvenAddresses: async () => [],
    });
  const signUp = (email: string) => policy().checkSignUp({ email, hasAnyAccount: true });
  const allow = (domain: string) =>
    allowlist.createAll({
      rows: [
        {
          id: `plus_${domain}`,
          domain,
          reason: null,
          allowedById: "user_ops",
          via: "ops",
          staffAccessRequestId: null,
          createdAt: nowInstant(),
        },
      ],
    });

  beforeEach(() => {
    settings = { mode: "open", allowedDomains: [], adminEmails: [], refuseDisposableEmails: false };
    stored = [];
    lookups = [];
    lookupFails = false;
    licence = "licensed";
    licenceChecks = 0;
    isSaas = true;
    restrictEmailAliases = false;
    allowlist = MemoryPlusAddressDomainRepository.create();
    ruleAllowedDomains = [];
    ruleAdminEmails = [];
  });

  describe("given an account exists for sam@mailbox.example", () => {
    beforeEach(() => {
      stored = ["sam@mailbox.example"];
    });

    /** @scenario "A plus address whose inbox already has an account is refused" */
    it("refuses sam+trial as a taken inbox and carries the holding account's address", async () => {
      const verdict = await signUp("sam+trial@mailbox.example");

      expect(refusalCode(verdict)).toBe("auth_sign_up_inbox_taken");
      expect(verdict).toEqual({
        allowed: false,
        reason: "inbox_taken",
        holderEmail: "sam@mailbox.example",
        holderUserId: expect.any(String),
      });
      expect(lookups).toEqual(["sam@mailbox.example"]);
    });
  });

  describe("given no account holds the inbox", () => {
    /** @scenario "A plus address on a free inbox is admitted" */
    it("looks the inbox up and admits sam+trial", async () => {
      expect(refusalCode(await signUp("sam+trial@mailbox.example"))).toBe("admitted");
      expect(lookups).toEqual(["sam@mailbox.example"]);
    });
  });

  describe("given an account exists for sam+old@mailbox.example", () => {
    /** @scenario "A plain address whose inbox a plus address already holds is refused" */
    it("refuses the plain address", async () => {
      stored = ["sam+old@mailbox.example"];

      expect(refusalCode(await signUp("sam@mailbox.example"))).toBe("auth_sign_up_inbox_taken");
    });
  });

  describe("given an account exists for sam+a@mailbox.example", () => {
    /** @scenario "A second plus tag on the same inbox is refused" */
    it("refuses sam+b", async () => {
      stored = ["sam+a@mailbox.example"];

      expect(refusalCode(await signUp("sam+b@mailbox.example"))).toBe("auth_sign_up_inbox_taken");
    });
  });

  describe("given an account exists for an address whose name is only a tag", () => {
    it("refuses another tag-only address on the same domain", async () => {
      stored = ["+a@mailbox.example"];

      expect(refusalCode(await signUp("+b@mailbox.example"))).toBe("auth_sign_up_inbox_taken");
    });
  });

  describe("given an account exists for john@gmail.com", () => {
    beforeEach(() => {
      stored = ["john@gmail.com"];
    });

    /** @scenario "Gmail dots, capitals and googlemail.com are the same inbox" */
    it("refuses every Gmail spelling of the inbox", async () => {
      for (const email of ["J.ohn@googlemail.com", "j.o.hn+x@gmail.com"]) {
        expect(refusalCode(await signUp(email))).toBe("auth_sign_up_inbox_taken");
      }
      expect(lookups).toEqual(["john@gmail.com", "john@gmail.com"]);
    });

    /** @scenario "Cloud applies the rule without the setting and reads no licence" */
    it("refuses a spelling on Cloud without the setting and without asking the licence", async () => {
      expect(refusalCode(await signUp("j.ohn@gmail.com"))).toBe("auth_sign_up_inbox_taken");
      expect(licenceChecks).toBe(0);
    });

    describe("when the installation is self-hosted", () => {
      beforeEach(() => {
        isSaas = false;
      });

      /** @scenario "A self-hosted installation admits a taken inbox by default, even with a licence" */
      it("admits the spelling without asking the licence or looking the inbox up", async () => {
        expect(refusalCode(await signUp("j.ohn@gmail.com"))).toBe("admitted");
        expect(licenceChecks).toBe(0);
        expect(lookups).toEqual([]);
      });

      /** @scenario "A licensed self-hosted installation that opts in refuses a taken inbox" */
      it("refuses the spelling once it opts in with a licence", async () => {
        restrictEmailAliases = true;

        expect(refusalCode(await signUp("j.ohn@gmail.com"))).toBe("auth_sign_up_inbox_taken");
        expect(licenceChecks).toBe(1);
      });

      /** @scenario "An unlicensed installation that opts in admits a taken inbox" */
      it("asks the licence and admits the spelling without a lookup", async () => {
        restrictEmailAliases = true;
        licence = "unlicensed";

        expect(refusalCode(await signUp("j.ohn@gmail.com"))).toBe("admitted");
        expect(lookups).toEqual([]);
      });

      /** @scenario "A sign-up fails as an unknown error when an opted-in licence cannot be checked" */
      it("fails with the licence store's own error", async () => {
        restrictEmailAliases = true;
        licence = "unreadable";

        await expect(signUp("sam+trial@mailbox.example")).rejects.toThrow(
          "licence store unreachable",
        );
      });
    });
  });

  describe("given an account exists for john@outlook.example", () => {
    /** @scenario "A dot stays part of the name off Gmail" */
    it("admits j.ohn as another inbox", async () => {
      stored = ["john@outlook.example"];

      expect(refusalCode(await signUp("j.ohn@outlook.example"))).toBe("admitted");
      expect(lookups).toEqual(["j.ohn@outlook.example"]);
    });
  });

  describe("given acme-labs.example is allowlisted", () => {
    /** @scenario "An allowlisted domain lets plus addresses share an inbox" */
    it("admits sam+qa although sam has an account", async () => {
      await allow("acme-labs.example");
      stored = ["sam@acme-labs.example"];

      expect(refusalCode(await signUp("sam+qa@acme-labs.example"))).toBe("admitted");
    });
  });

  describe("given langwatch.ai is allowlisted", () => {
    /** @scenario "A subdomain of an allowlisted domain is exempt and a look-alike is not" */
    it("admits a subdomain and refuses a look-alike", async () => {
      await allow("langwatch.ai");
      stored = ["sam@eu.langwatch.ai", "sam@notlangwatch.ai"];

      expect(refusalCode(await signUp("sam+qa@eu.langwatch.ai"))).toBe("admitted");
      expect(refusalCode(await signUp("sam+qa@notlangwatch.ai"))).toBe("auth_sign_up_inbox_taken");
    });
  });

  describe("given SIGN_UP_ALLOWED_DOMAINS lists a Unicode domain", () => {
    /** @scenario "A domain in SIGN_UP_ALLOWED_DOMAINS is exempt, in its ASCII form too" */
    it("admits a shared inbox on it, typed in Unicode", async () => {
      ruleAllowedDomains = ["bücher.example"];
      stored = ["reader@xn--bcher-kva.example"];

      expect(refusalCode(await signUp("reader+tag@xn--bcher-kva.example"))).toBe("admitted");
      expect(refusalCode(await signUp("reader+tag@bücher.example"))).toBe("admitted");
    });
  });

  describe("given ADMIN_EMAILS lists owner+root@acme.example", () => {
    /** @scenario "An exact address in ADMIN_EMAILS is admitted" */
    it("admits that address and refuses another tag on the same inbox", async () => {
      ruleAdminEmails = ["Owner+Root@acme.example"];
      stored = ["owner@acme.example"];

      expect(refusalCode(await signUp("owner+root@acme.example"))).toBe("admitted");
      expect(refusalCode(await signUp("owner+other@acme.example"))).toBe(
        "auth_sign_up_inbox_taken",
      );
    });
  });

  describe("when the settings refuse the address too", () => {
    it("answers the settings' refusal first, so a taken and a free inbox read alike", async () => {
      settings = { ...settings, mode: "invite_only" };
      stored = ["sam@mailbox.example"];

      expect(refusalCode(await signUp("sam+trial@mailbox.example"))).toBe(
        refusalCode(await signUp("kim+trial@mailbox.example")),
      );
    });
  });

  describe("when the account lookup fails", () => {
    /** @scenario "A sign-up fails as an unknown error when the inbox cannot be looked up" */
    it("fails with the store's own error, never an admission", async () => {
      lookupFails = true;

      const failure = await signUp("sam+trial@mailbox.example").catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect(failure).not.toBeInstanceOf(HandledError);
    });
  });
});
