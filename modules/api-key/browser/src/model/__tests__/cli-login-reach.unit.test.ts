import { describe, expect, it } from "vitest";

import { homeOrganizationFor, type ReachOrganization } from "../cli-login-reach.ts";

const organization = (id: string): ReachOrganization => ({
  id,
  name: id.toUpperCase(),
  slug: id,
  role: "MEMBER",
  governed: true,
  projects: [],
});

describe("homeOrganizationFor", () => {
  describe("when a picked organization is no longer in the list he belongs to", () => {
    /** @scenario "The approval page never anchors a login in an organization it no longer lists" */
    it("anchors the login in a picked organization still listed", () => {
      const home = homeOrganizationFor({
        reach: { kind: "organizations", organizationIds: ["globex", "acme"] },
        organizations: [organization("acme")],
        preferredOrganizationId: "globex",
      });

      expect(home).toBe("acme");
    });

    it("has no home when none of the picked organizations is listed", () => {
      const home = homeOrganizationFor({
        reach: { kind: "organizations", organizationIds: ["globex"] },
        organizations: [organization("acme")],
        preferredOrganizationId: null,
      });

      expect(home).toBeNull();
    });
  });
});
