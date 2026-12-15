/**
 * @vitest-environment node
 * The plus-address allowlist (ADR-221): an operator's signed change claims its nonce once and is
 * all or none; an agent's skips what is already so. Over the memory repositories.
 * @see modules/organization/specs/plus-address-domains.feature
 */
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import { HandledError } from "@langwatch/handled-error";
import type { PlusAddressDomainsActor } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";
import { beforeEach, describe, expect, it } from "vitest";

import { MemoryPlusAddressDecisionClaimRepository } from "../../repositories/memory/memory.plus-address-decision-claim.repository.ts";
import { MemoryPlusAddressDomainRepository } from "../../repositories/memory/memory.plus-address-domain.repository.ts";
import type { PlusAddressDecisionClaimRepository } from "../../repositories/plus-address-decision-claim.repository.ts";
import { PlusAddressDomainService } from "../plus-address-domain.service.ts";
import { PlusAddressPolicyService } from "../plus-address-policy.service.ts";

const STAMP = Temporal.Instant.from("2031-03-01T09:00:00Z");

const olivia: Awaited<ReturnType<UserApi["getProfiles"]>>[number] = {
  id: "user_olivia",
  name: "Olivia",
  email: "olivia@langwatch.example",
  emailVerified: true,
  image: null,
  pendingSsoSetup: false,
  createdAt: new Date("2030-01-01T00:00:00Z"),
  updatedAt: new Date("2030-01-01T00:00:00Z"),
  lastLoginAt: null,
  deactivatedAt: null,
  lastHomePath: null,
  tracesExplorerTourDismissedAt: null,
};

const operator = (nonce: string): PlusAddressDomainsActor => ({
  kind: "operator",
  userId: olivia.id,
  nonce,
});
const agent: PlusAddressDomainsActor = {
  kind: "agent",
  operatorUserId: olivia.id,
  requestId: "req_1",
};

/** The error a promise rejected with, or null when it resolved. */
async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (error: unknown) => error,
  );
}

describe("PlusAddressDomainService", () => {
  let repository: MemoryPlusAddressDomainRepository;
  let claims: PlusAddressDecisionClaimRepository;
  let licence: "licensed" | "unlicensed" | "unreachable";
  let isSaas: boolean;
  let restrictEmailAliases: boolean;

  const service = () =>
    PlusAddressDomainService.create({
      repository,
      claims,
      users: createApiFixture<UserApi>(
        {
          getProfiles: async ({ userIds }) => (userIds.includes(olivia.id) ? [olivia] : []),
        },
        "UserApi",
      ),
      rule: PlusAddressPolicyService.create({
        allowlist: repository,
        accounts: createApiFixture<UserApi>({ findInboxHolders: async () => [] }, "UserApi"),
        isSaas,
        restrictEmailAliases,
        licensing: createApiFixture<LicensingApi>(
          {
            getPlatformSsoLicence: async () => {
              if (licence === "unreachable") throw new Error("the licence store timed out");
              return licence;
            },
          },
          "LicensingApi",
        ),
        allowedDomains: [],
        adminEmails: [],
      }),
      now: () => STAMP,
    });
  const listed = async () => (await service().find()).domains.map(({ domain }) => domain);
  const allow = (domains: string[], by: PlusAddressDomainsActor, reason: string | null = null) =>
    service().change({ change: "allow", domains, reason, by });
  const remove = (domains: string[], by: PlusAddressDomainsActor) =>
    service().change({ change: "remove", domains, reason: null, by });

  beforeEach(() => {
    repository = MemoryPlusAddressDomainRepository.create();
    claims = MemoryPlusAddressDecisionClaimRepository.create();
    licence = "licensed";
    isSaas = true;
    restrictEmailAliases = false;
  });

  describe("when an operator's signed change allows a domain", () => {
    /** @scenario "An operator's signed change allows a domain and it is listed with who, when and how" */
    it("lists it with the reason, the operator, the time and the Ops screen", async () => {
      await expect(allow(["acme-labs.example"], operator("n1"), "Team testing")).resolves.toEqual({
        change: "allow",
        changed: ["acme-labs.example"],
        unchanged: [],
      });

      await expect(service().find()).resolves.toEqual({
        enforced: true,
        domains: [
          {
            domain: "acme-labs.example",
            reason: "Team testing",
            allowedBy: { userId: olivia.id, email: olivia.email },
            via: "ops",
            staffAccessRequestId: null,
            createdAt: STAMP.epochMilliseconds,
          },
        ],
      });
    });
  });

  describe("when an operator's signed change removes a domain", () => {
    /** @scenario "An operator's signed change removes a domain" */
    it("no longer lists it", async () => {
      await allow(["acme-labs.example"], operator("n1"));

      await expect(remove(["acme-labs.example"], operator("n2"))).resolves.toEqual({
        change: "remove",
        changed: ["acme-labs.example"],
        unchanged: [],
      });
      await expect(listed()).resolves.toEqual([]);
    });
  });

  describe("when a signed change arrives again", () => {
    /** @scenario "A signed change's nonce is claimed once" */
    it("refuses the replay by its used nonce and leaves the list as the later change left it", async () => {
      await allow(["a.example"], operator("n1"));
      await remove(["a.example"], operator("n2"));

      const replay = await failureOf(allow(["a.example"], operator("n1")));

      expect(replay).toMatchObject({ code: "plus_address_domain_decision_used" });
      await expect(listed()).resolves.toEqual([]);
    });

    it("claims a nonce once in the memory store", async () => {
      await expect(claims.claim({ nonce: "n9" })).resolves.toBe(true);
      await expect(claims.claim({ nonce: "n9" })).resolves.toBe(false);
    });
  });

  describe("when the nonce store cannot be reached", () => {
    /** @scenario "A change whose nonce cannot be claimed writes nothing" */
    it("fails the change and allowlists nothing", async () => {
      claims = createApiFixture<PlusAddressDecisionClaimRepository>(
        {
          claim: async () => {
            throw new Error("redis unreachable");
          },
        },
        "PlusAddressDecisionClaimRepository",
      );

      const failure = await failureOf(allow(["a.example"], operator("n1")));

      expect(failure).toBeInstanceOf(Error);
      expect(HandledError.isHandled(failure)).toBe(false);
      await expect(listed()).resolves.toEqual([]);
    });
  });

  describe("when a domain is typed with spaces, an at sign, a trailing dot or Unicode", () => {
    /** @scenario "A domain is stored lowercase in its ASCII form without a leading at sign or dot" */
    it("stores the lowercase ASCII form", async () => {
      await allow([" @Acme-Labs.EXAMPLE. ", "Bücher.example"], operator("n1"));

      expect((await listed()).toSorted()).toEqual(["acme-labs.example", "xn--bcher-kva.example"]);
    });
  });

  describe("when a name is not a domain, a public suffix or a consumer mail provider", () => {
    /** @scenario "A name that is not a domain, a public suffix or a consumer mail provider is refused" */
    it("refuses each by its code, spends no nonce and allowlists nothing", async () => {
      const cases = [
        ["not a domain", "plus_address_domain_invalid"],
        ["com", "plus_address_domain_bare_suffix"],
        ["co.uk", "plus_address_domain_bare_suffix"],
        ["gmail.com", "plus_address_domain_mail_provider"],
      ] as const;

      for (const [domain, code] of cases) {
        const failure = await failureOf(allow(["fine.example", domain], operator("n1")));
        expect(failure).toMatchObject({ code });
      }
      await expect(listed()).resolves.toEqual([]);
      await expect(claims.claim({ nonce: "n1" })).resolves.toBe(true);
    });
  });

  describe("when the domain is already allowlisted", () => {
    /** @scenario "A domain already allowlisted is refused" */
    it("refuses an operator's second allow of it, in any case, and writes none of the batch", async () => {
      await allow(["acme-labs.example"], operator("n1"));

      const failure = await failureOf(
        allow(["beside.example", "ACME-LABS.example"], operator("n2")),
      );

      expect(failure).toMatchObject({ code: "plus_address_domain_duplicate" });
      await expect(listed()).resolves.toEqual(["acme-labs.example"]);
    });
  });

  describe("when an operator removes a domain that is not listed", () => {
    /** @scenario "Removing a domain that is not listed is refused" */
    it("refuses it as not found and removes none of the batch", async () => {
      await allow(["kept.example"], operator("n1"));

      const failure = await failureOf(
        remove(["kept.example", "never-listed.example"], operator("n2")),
      );

      expect(failure).toMatchObject({ code: "plus_address_domain_not_found" });
      await expect(listed()).resolves.toEqual(["kept.example"]);
    });
  });

  describe("when an approved agent changes the list", () => {
    /** @scenario "An agent's change records the operator who approved it and the request" */
    it("lists the domain under the approving operator, the agent and the request", async () => {
      await allow(["acme-labs.example"], agent);

      await expect(service().find()).resolves.toMatchObject({
        domains: [
          {
            domain: "acme-labs.example",
            allowedBy: { userId: olivia.id, email: olivia.email },
            via: "agent",
            staffAccessRequestId: "req_1",
          },
        ],
      });
    });

    /** @scenario "An agent's change skips a domain already in that state and writes the rest" */
    it("writes only what changes and names the rest as unchanged, each way and run twice", async () => {
      await allow(["a.example"], operator("n1"));

      await expect(allow(["a.example", "b.example"], agent)).resolves.toEqual({
        change: "allow",
        changed: ["b.example"],
        unchanged: ["a.example"],
      });
      const { domains } = await service().find();
      expect(
        domains.map(({ domain, via }) => `${domain}:${via}`).toSorted((a, b) => a.localeCompare(b)),
      ).toEqual(["a.example:ops", "b.example:agent"]);
      await expect(allow(["b.example"], agent)).resolves.toEqual({
        change: "allow",
        changed: [],
        unchanged: ["b.example"],
      });

      await expect(remove(["b.example", "c.example"], agent)).resolves.toEqual({
        change: "remove",
        changed: ["b.example"],
        unchanged: ["c.example"],
      });
      await expect(remove(["b.example"], agent)).resolves.toEqual({
        change: "remove",
        changed: [],
        unchanged: ["b.example"],
      });
      await expect(listed()).resolves.toEqual(["a.example"]);
    });
  });

  describe("when the installation is self-hosted with a licence", () => {
    /** @scenario "The list says whether the rule is enforced here" */
    it("answers not enforced until SIGN_UP_RESTRICT_EMAIL_ALIASES is on, with the domains", async () => {
      await allow(["acme-labs.example"], operator("n1"));
      isSaas = false;

      await expect(service().find()).resolves.toMatchObject({
        enforced: false,
        domains: [{ domain: "acme-labs.example" }],
      });
      restrictEmailAliases = true;
      await expect(service().find()).resolves.toMatchObject({ enforced: true });
    });
  });

  describe("when the installation opts in and the licence cannot be checked", () => {
    /** @scenario "The list is not answered when the licence cannot be checked" */
    it("fails the read rather than answering that the rule is not enforced", async () => {
      await allow(["acme-labs.example"], operator("n1"));
      isSaas = false;
      restrictEmailAliases = true;
      licence = "unreachable";

      await expect(service().find()).rejects.toThrow("the licence store timed out");
    });
  });

  describe("when the rule reads which stored names are listed", () => {
    it("answers the listed names among them, by exact name", async () => {
      await allow(["acme-labs.example"], operator("n1"));

      await expect(
        service().findListed({ domains: ["acme-labs.example", "eu.acme-labs.example"] }),
      ).resolves.toEqual(["acme-labs.example"]);
    });
  });
});
