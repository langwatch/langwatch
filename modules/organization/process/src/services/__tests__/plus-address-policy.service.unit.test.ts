/**
 * @vitest-environment node
 * The one-account-per-inbox rule alone (ADR-221): what it reads before it answers, and the gate
 * the Ops overview reports.
 * @see specs/auth/sign-up-one-account-per-inbox.feature
 */
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { InboxHolder, UserApi, UserProfile } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { MemoryPlusAddressDomainRepository } from "../../repositories/memory/memory.plus-address-domain.repository.ts";
import { PlusAddressPolicyService } from "../plus-address-policy.service.ts";

const SAM: InboxHolder = { userId: "user_sam", email: "sam@mailbox.example", createdBy: null };
const TRIAL: InboxHolder = {
  userId: "user_trial",
  email: "sam+trial@mailbox.example",
  createdBy: null,
};
const LATER: InboxHolder = {
  userId: "user_later",
  email: "sam+later@mailbox.example",
  createdBy: null,
};
const OLD_TAG: InboxHolder = {
  userId: "user_old_tag",
  email: "sam+old@mailbox.example",
  createdBy: null,
};
/** A directory account SCIM minted after the others. */
const SVC: InboxHolder = {
  userId: "user_svc",
  email: "sam+svc@mailbox.example",
  createdBy: "system:scim",
};
const AT = new Date(Date.UTC(2026, 11, 5, 9));

/** An account as user answers it, active. */
function profileOf({ userId, email }: InboxHolder): UserProfile {
  return {
    id: userId,
    name: null,
    email,
    emailVerified: true,
    image: null,
    pendingSsoSetup: false,
    createdAt: AT,
    updatedAt: AT,
    lastLoginAt: null,
    deactivatedAt: null,
  };
}

/** The after-the-fact question: the new account as user reads it, and the inbox's holders. */
function afterTheFact({
  account,
  holders,
  isSaas = true,
  restrictEmailAliases = false,
  allowedDomains = [],
  adminEmails = [],
}: {
  account?: InboxHolder | null;
  holders?: UserApi["findInboxHolders"];
  isSaas?: boolean;
  restrictEmailAliases?: boolean;
  allowedDomains?: string[];
  adminEmails?: string[];
}): PlusAddressPolicyService {
  return PlusAddressPolicyService.create({
    allowlist: MemoryPlusAddressDomainRepository.create(),
    accounts: createApiFixture<UserApi>(
      {
        ...(account === undefined
          ? {}
          : { findById: async () => (account === null ? null : profileOf(account)) }),
        ...(holders === undefined ? {} : { findInboxHolders: holders }),
      },
      "UserApi",
    ),
    isSaas,
    restrictEmailAliases,
    licensing: createApiFixture<LicensingApi>({}, "LicensingApi"),
    allowedDomains,
    adminEmails,
  });
}

function ruleWith({
  isSaas,
  restrictEmailAliases,
  licence,
}: {
  isSaas: boolean;
  restrictEmailAliases: boolean;
  licence?: "licensed" | "unlicensed";
}): PlusAddressPolicyService {
  return PlusAddressPolicyService.create({
    allowlist: MemoryPlusAddressDomainRepository.create(),
    accounts: createApiFixture<UserApi>({ findInboxHolders: async () => [] }, "UserApi"),
    isSaas,
    restrictEmailAliases,
    licensing: createApiFixture<LicensingApi>(
      licence === undefined ? {} : { getPlatformSsoLicence: async () => licence },
      "LicensingApi",
    ),
    allowedDomains: [],
    adminEmails: ["owner+root@acme.example"],
  });
}

describe("PlusAddressPolicyService", () => {
  describe("when the address is an exact ADMIN_EMAILS entry", () => {
    it("admits it without asking the gate or looking the inbox up", async () => {
      const rule = ruleWith({ isSaas: false, restrictEmailAliases: true });

      await expect(rule.check({ email: "Owner+Root@acme.example" })).resolves.toEqual({
        allowed: true,
        via: "exempt",
      });
    });
  });

  describe("when the text is no address", () => {
    it("admits it as free without looking anything up", async () => {
      const rule = ruleWith({ isSaas: true, restrictEmailAliases: false });

      await expect(rule.check({ email: "+tag@" })).resolves.toEqual({
        allowed: true,
        via: "free",
      });
    });
  });

  describe("when the Ops overview asks whether the rule applies", () => {
    it("answers yes on Cloud, no on a self-hosted default, and the licence once opted in", async () => {
      await expect(
        ruleWith({ isSaas: true, restrictEmailAliases: false }).enforced(),
      ).resolves.toBe(true);
      await expect(
        ruleWith({ isSaas: false, restrictEmailAliases: false }).enforced(),
      ).resolves.toBe(false);
      await expect(
        ruleWith({ isSaas: false, restrictEmailAliases: true, licence: "licensed" }).enforced(),
      ).resolves.toBe(true);
      await expect(
        ruleWith({ isSaas: false, restrictEmailAliases: true, licence: "unlicensed" }).enforced(),
      ).resolves.toBe(false);
    });
  });

  describe("when a new account's created fact asks which claims on its inbox are refused", () => {
    /** @scenario "An account created on an inbox an older account holds is deactivated" */
    it("refuses the new account, naming the oldest account and the domain, never an address", async () => {
      const rule = afterTheFact({ account: TRIAL, holders: async () => [SAM, TRIAL] });

      await expect(rule.findRefusedClaims({ userId: TRIAL.userId })).resolves.toEqual([
        { userId: TRIAL.userId, holderUserId: SAM.userId, domain: "mailbox.example" },
      ]);
    });

    /** @scenario "Two accounts created at the same moment on one inbox leave exactly one active" */
    it("refuses the newer account when the older account's fact is handled after both exist", async () => {
      const rule = afterTheFact({ account: SAM, holders: async () => [SAM, TRIAL] });

      await expect(rule.findRefusedClaims({ userId: SAM.userId })).resolves.toEqual([
        { userId: TRIAL.userId, holderUserId: SAM.userId, domain: "mailbox.example" },
      ]);
    });

    /** @scenario "Accounts that shared an inbox before the new one are left alone" */
    it("refuses the new account and any after it, never an older account", async () => {
      const rule = afterTheFact({
        account: TRIAL,
        holders: async () => [SAM, OLD_TAG, TRIAL, LATER],
      });

      await expect(rule.findRefusedClaims({ userId: TRIAL.userId })).resolves.toEqual([
        { userId: TRIAL.userId, holderUserId: SAM.userId, domain: "mailbox.example" },
        { userId: LATER.userId, holderUserId: SAM.userId, domain: "mailbox.example" },
      ]);
    });

    /** @scenario "A directory-provisioned account on a taken inbox stays active" */
    it("never refuses an account SCIM created, even one created after the new account", async () => {
      const rule = afterTheFact({ account: SAM, holders: async () => [SAM, SVC, TRIAL] });

      await expect(rule.findRefusedClaims({ userId: SAM.userId })).resolves.toEqual([
        { userId: TRIAL.userId, holderUserId: SAM.userId, domain: "mailbox.example" },
      ]);
    });

    /** @scenario "A free inbox, an exempt domain or the self-hosted default changes nothing after the fact" */
    it("refuses nothing for the only account on its inbox", async () => {
      const rule = afterTheFact({ account: TRIAL, holders: async () => [TRIAL] });

      await expect(rule.findRefusedClaims({ userId: TRIAL.userId })).resolves.toEqual([]);
    });

    /** @scenario "A free inbox, an exempt domain or the self-hosted default changes nothing after the fact" */
    it("refuses nothing on an exempt domain", async () => {
      const rule = afterTheFact({
        account: TRIAL,
        holders: async () => [SAM, TRIAL],
        allowedDomains: ["mailbox.example"],
      });

      await expect(rule.findRefusedClaims({ userId: TRIAL.userId })).resolves.toEqual([]);
    });

    /** @scenario "A free inbox, an exempt domain or the self-hosted default changes nothing after the fact" */
    it("refuses nothing where the rule does not apply, reading no account", async () => {
      const rule = afterTheFact({ isSaas: false, restrictEmailAliases: false });

      await expect(rule.findRefusedClaims({ userId: TRIAL.userId })).resolves.toEqual([]);
    });

    /** @scenario "An exact ADMIN_EMAILS address is never deactivated after the fact" */
    it("never refuses a new account at an exact ADMIN_EMAILS address", async () => {
      const rule = afterTheFact({
        account: TRIAL,
        holders: async () => [SAM, TRIAL],
        adminEmails: ["Sam+Trial@mailbox.example"],
      });

      await expect(rule.findRefusedClaims({ userId: TRIAL.userId })).resolves.toEqual([]);
    });

    /** @scenario "An exact ADMIN_EMAILS address is never deactivated after the fact" */
    it("still refuses a newer account when the ADMIN_EMAILS account is the oldest", async () => {
      const rule = afterTheFact({
        account: SAM,
        holders: async () => [SAM, TRIAL],
        adminEmails: [SAM.email],
      });

      await expect(rule.findRefusedClaims({ userId: SAM.userId })).resolves.toEqual([
        { userId: TRIAL.userId, holderUserId: SAM.userId, domain: "mailbox.example" },
      ]);
    });

    /** @scenario "An exact ADMIN_EMAILS address is never deactivated after the fact" */
    it("never refuses an ADMIN_EMAILS account created after the new one", async () => {
      const rule = afterTheFact({
        account: SAM,
        holders: async () => [SAM, TRIAL, LATER],
        adminEmails: [LATER.email],
      });

      await expect(rule.findRefusedClaims({ userId: SAM.userId })).resolves.toEqual([
        { userId: TRIAL.userId, holderUserId: SAM.userId, domain: "mailbox.example" },
      ]);
    });

    /** @scenario "A free inbox, an exempt domain or the self-hosted default changes nothing after the fact" */
    it("refuses nothing for an account gone, holding no address, or no longer on the inbox", async () => {
      await expect(
        afterTheFact({ account: null }).findRefusedClaims({ userId: TRIAL.userId }),
      ).resolves.toEqual([]);
      await expect(
        afterTheFact({ account: { ...TRIAL, email: "+tag@" } }).findRefusedClaims({
          userId: TRIAL.userId,
        }),
      ).resolves.toEqual([]);
      await expect(
        afterTheFact({ account: TRIAL, holders: async () => [SAM] }).findRefusedClaims({
          userId: TRIAL.userId,
        }),
      ).resolves.toEqual([]);
    });

    /** @scenario "A failed lookup after the fact is retried, never taken as a free inbox" */
    it("throws when the inbox cannot be looked up, so the fact is retried", async () => {
      const rule = afterTheFact({
        account: TRIAL,
        holders: async () => {
          throw new Error("account lookup unavailable");
        },
      });

      await expect(rule.findRefusedClaims({ userId: TRIAL.userId })).rejects.toThrow(
        "account lookup unavailable",
      );
    });
  });
});
