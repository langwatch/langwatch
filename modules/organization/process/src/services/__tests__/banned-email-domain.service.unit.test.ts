/**
 * @vitest-environment node
 * @see modules/organization/specs/banned-email-domains.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type { UserApi, UserFullProfile } from "@langwatch/user-contract";
import { beforeEach, describe, expect, it } from "vitest";

import { MemoryBannedEmailDomainRepository } from "../../repositories/memory/memory.banned-email-domain.repository.ts";
import { BannedEmailDomainService } from "../banned-email-domain.service.ts";

const AT = Temporal.Instant.from("2026-12-02T16:42:00Z");

const OLIVIA: UserFullProfile = {
  id: "user_olivia",
  name: "Olivia",
  email: "olivia@acme.example",
  emailVerified: true,
  image: null,
  pendingSsoSetup: false,
  createdAt: new Date(AT.epochMilliseconds),
  updatedAt: new Date(AT.epochMilliseconds),
  lastLoginAt: null,
  deactivatedAt: null,
  lastHomePath: null,
  tracesExplorerTourDismissedAt: null,
};

/** The user module as organization asks it: each known operator's profile by id. */
const users = createApiFixture<UserApi>({
  getProfiles: async ({ userIds }) => (userIds.includes(OLIVIA.id) ? [OLIVIA] : []),
});

describe("BannedEmailDomainService", () => {
  let repository: MemoryBannedEmailDomainRepository;
  let service: BannedEmailDomainService;

  beforeEach(() => {
    repository = MemoryBannedEmailDomainRepository.create();
    service = BannedEmailDomainService.create({ repository, users, now: () => AT });
  });

  const codeOf = async (promise: Promise<unknown>): Promise<string | undefined> => {
    try {
      await promise;
      return undefined;
    } catch (error) {
      return (error as { code?: string }).code;
    }
  };

  describe("when an operator bans a domain", () => {
    /** @scenario "An operator bans a domain with a reason and it is listed with who and when" */
    it("lists it with the reason, the operator, the time and the Ops screen", async () => {
      await service.ban({
        domains: ["spam-one.example"],
        reason: "Sign-up wave",
        by: { kind: "operator", userId: "user_olivia" },
      });

      await expect(service.find()).resolves.toEqual([
        {
          domain: "spam-one.example",
          reason: "Sign-up wave",
          bannedBy: { userId: "user_olivia", email: "olivia@acme.example" },
          via: "ops",
          staffAccessRequestId: null,
          createdAt: AT.epochMilliseconds,
        },
      ]);
    });

    /** @scenario "A domain is stored lowercase without a leading at sign, dot or trailing dot" */
    it("stores the normalised domain", async () => {
      const [banned] = await service.ban({
        domains: [" @Spam-One.EXAMPLE. "],
        reason: null,
        by: { kind: "operator", userId: "user_olivia" },
      });

      expect(banned?.domain).toBe("spam-one.example");
    });

    /** @scenario "A malformed domain is refused" */
    it("refuses a malformed domain and bans nothing, even beside a valid one", async () => {
      await expect(
        codeOf(
          service.ban({
            domains: ["fine.example", "not a domain"],
            reason: null,
            by: { kind: "operator", userId: "user_olivia" },
          }),
        ),
      ).resolves.toBe("banned_email_domain_invalid");
      await expect(service.find()).resolves.toEqual([]);
    });

    it("refuses a bare suffix", async () => {
      await expect(
        codeOf(
          service.ban({
            domains: ["com"],
            reason: null,
            by: { kind: "operator", userId: "user_olivia" },
          }),
        ),
      ).resolves.toBe("banned_email_domain_bare_suffix");
    });

    /** @scenario "A domain already banned is refused" */
    it("refuses a domain already banned, whatever its case", async () => {
      const by = { kind: "operator", userId: "user_olivia" } as const;
      await service.ban({ domains: ["spam-one.example"], reason: null, by });

      await expect(
        codeOf(service.ban({ domains: ["SPAM-ONE.example"], reason: null, by })),
      ).resolves.toBe("banned_email_domain_duplicate");
      await expect(service.find()).resolves.toHaveLength(1);
    });
  });

  describe("when the operator's email cannot be read", () => {
    /** @scenario "A ban that cannot read its operator's email writes nothing" */
    it("refuses before writing, so no committed ban answers with a failure", async () => {
      const failing = BannedEmailDomainService.create({
        repository,
        users: createApiFixture<UserApi>({
          getProfiles: () => Promise.reject(new Error("the user module is unreachable")),
        }),
        now: () => AT,
      });

      await expect(
        failing.ban({
          domains: ["spam-one.example"],
          reason: null,
          by: { kind: "agent", operatorUserId: "user_olivia", requestId: "req_1" },
        }),
      ).rejects.toThrow(/unreachable/);
      await expect(repository.findAll()).resolves.toEqual([]);
    });
  });

  describe("when an operator unbans a domain", () => {
    /** @scenario "An operator unbans a domain" */
    it("drops it from the list", async () => {
      await service.ban({
        domains: ["spam-one.example"],
        reason: null,
        by: { kind: "operator", userId: "user_olivia" },
      });

      await service.unban({ domain: "Spam-One.example" });

      await expect(service.find()).resolves.toEqual([]);
    });

    /** @scenario "A banned domain a later rule refuses can still be unbanned" */
    it("unbans a stored domain the ban would refuse today", async () => {
      await repository.createAll({
        rows: [
          {
            id: "bannedemaildomain_old",
            domain: "gmail.com",
            reason: null,
            bannedById: "user_olivia",
            via: "ops",
            staffAccessRequestId: null,
            createdAt: AT,
          },
        ],
      });

      await service.unban({ domain: "Gmail.com" });

      await expect(service.find()).resolves.toEqual([]);
    });

    /** @scenario "Unbanning a domain that is not banned is refused" */
    it("refuses a domain that is not banned", async () => {
      await expect(codeOf(service.unban({ domain: "never-banned.example" }))).resolves.toBe(
        "banned_email_domain_not_found",
      );
    });
  });

  describe("when an agent's ban skips listed domains", () => {
    /** @scenario "An agent's ban skips a domain listed meanwhile and bans the rest" */
    it("writes only the unlisted domain and answers with it", async () => {
      await service.ban({
        domains: ["a.example"],
        reason: null,
        by: { kind: "operator", userId: "user_olivia" },
      });

      const written = await service.ban({
        domains: ["a.example", "b.example"],
        reason: "Sign-up wave",
        by: { kind: "agent", operatorUserId: "user_olivia", requestId: "req_1" },
        onListed: "skip",
      });

      expect(written).toMatchObject([{ domain: "b.example", via: "agent" }]);
      const listed = await service.find();
      expect(listed.find(({ domain }) => domain === "a.example")).toMatchObject({ via: "ops" });
      expect(listed).toHaveLength(2);
    });
  });

  describe("when an approved agent bans domains", () => {
    /** @scenario "An agent's ban records the operator who approved it and the request" */
    it("records the approving operator, the agent way and the request", async () => {
      await service.ban({
        domains: ["spam-two.example", "spam-four.example"],
        reason: "Sign-up wave",
        by: { kind: "agent", operatorUserId: "user_olivia", requestId: "req_1" },
      });

      const listed = await service.find();
      expect(listed.map(({ domain }) => domain).toSorted()).toEqual([
        "spam-four.example",
        "spam-two.example",
      ]);
      for (const row of listed) {
        expect(row).toMatchObject({
          bannedBy: { userId: "user_olivia", email: "olivia@acme.example" },
          via: "agent",
          staffAccessRequestId: "req_1",
        });
      }
    });
  });
});
