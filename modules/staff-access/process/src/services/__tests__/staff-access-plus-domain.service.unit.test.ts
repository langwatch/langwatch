/**
 * A request's domains are checked before approval (ADR-221, decision 8): an allow by the add-time
 * name checks, a removal by the stored form.
 * Spec: modules/staff-access/specs/staff-access-plus-address-domain.feature
 */
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import type {
  StaffAccessEventRepository,
  StaffAccessRequestRepository,
} from "../../repositories/staff-access.repository.ts";
import { StaffAccessPlusDomainService } from "../staff-access-plus-domain.service.ts";
import type { StaffAccessRefusalTrailService } from "../staff-access-refusal-trail.service.ts";
import type { StaffAccessSessionService } from "../staff-access-session.service.ts";

/** The service over a list that already holds `listed`, as it was before the name checks. */
function plusDomainsOver({ listed }: { listed: readonly string[] }) {
  return StaffAccessPlusDomainService.create({
    requests: createApiFixture<StaffAccessRequestRepository>({}, "StaffAccessRequestRepository"),
    events: createApiFixture<StaffAccessEventRepository>({}, "StaffAccessEventRepository"),
    sessions: createApiFixture<StaffAccessSessionService>({}, "StaffAccessSessionService"),
    organizations: createApiFixture<OrganizationApi>(
      {
        findListedPlusAddressDomains: async ({ domains }) =>
          domains.filter((domain) => listed.includes(domain)),
      },
      "OrganizationApi",
    ),
    refusals: createApiFixture<StaffAccessRefusalTrailService>(
      {},
      "StaffAccessRefusalTrailService",
    ),
    now: () => nowInstant(),
  });
}

describe("StaffAccessPlusDomainService.signableDomains", () => {
  describe("when the request removes a listed domain the name checks now refuse", () => {
    /** @scenario "A request to remove a listed domain the name checks now refuse is accepted" */
    it("names it in its stored form", async () => {
      const service = plusDomainsOver({ listed: ["gmail.com"] });

      await expect(
        service.signableDomains({ change: "remove", domains: ["Gmail.com"] }),
      ).resolves.toEqual(["gmail.com"]);
    });
  });

  describe("when the request allows that domain", () => {
    it("still refuses it by the add-time name checks", async () => {
      const service = plusDomainsOver({ listed: [] });

      await expect(
        service.signableDomains({ change: "allow", domains: ["gmail.com"] }),
      ).rejects.toMatchObject({ code: "plus_address_domain_mail_provider" });
    });
  });
});
