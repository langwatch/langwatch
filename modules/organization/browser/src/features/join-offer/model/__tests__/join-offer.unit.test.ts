import { describe, expect, it } from "vitest";

import { joinOfferView } from "../join-offer.ts";

/** Spec: specs/identity/join-before-create.feature, specs/identity/join-requests.feature */

const acme = { organizationId: "org_acme", name: "Acme", colleagueCount: 10 };
const globex = { organizationId: "org_globex", name: "Globex", colleagueCount: 5 };

describe("joinOfferView", () => {
  describe("given somebody who already asked", () => {
    it("shows the wait, named by the request itself", () => {
      expect(
        joinOfferView({
          decision: { outcome: "none" },
          waitingOn: [{ organizationId: "org_acme", organizationName: "Acme" }],
          currentOrganizationId: null,
        }),
      ).toEqual({ kind: "waiting", organizationNames: ["Acme"] });
    });
  });

  describe("given a request single sign-on raised on an organization no offer carries", () => {
    /** @scenario The welcome screen names the organization a request waits on */
    it("names it from the request itself", () => {
      expect(
        joinOfferView({
          decision: { outcome: "ask", organizations: [acme, globex] },
          waitingOn: [{ organizationId: "org_sso", organizationName: "ACME Corp" }],
          currentOrganizationId: null,
        }),
      ).toEqual({ kind: "waiting", organizationNames: ["ACME Corp"] });
    });

    /** @scenario The welcome screen names the organization a request waits on */
    it("names every organization waited on during onboarding", () => {
      expect(
        joinOfferView({
          decision: { outcome: "none" },
          waitingOn: [
            { organizationId: "org_sso", organizationName: "ACME Corp" },
            { organizationId: "org_globex", organizationName: "Globex" },
          ],
          currentOrganizationId: null,
        }),
      ).toEqual({ kind: "waiting", organizationNames: ["ACME Corp", "Globex"] });
    });
  });

  describe("given a domain whose single sign-on one organization owns", () => {
    const company = {
      outcome: "sso" as const,
      organization: { organizationId: "org_sso", name: "ACME Corp" },
    };

    /** @scenario The welcome screen names the single sign-on organization instead of offering workspaces */
    it("names that organization on the welcome screen", () => {
      expect(
        joinOfferView({ decision: company, waitingOn: [], currentOrganizationId: null }),
      ).toEqual({ kind: "company", organizationName: "ACME Corp" });
    });

    /** @scenario The invitation can be set aside without accepting it */
    it("steps aside when an invitation was set aside, so the screen beneath is reachable", () => {
      expect(
        joinOfferView({
          decision: company,
          waitingOn: [],
          currentOrganizationId: null,
          askHeldDown: true,
        }),
      ).toEqual({ kind: "nothing" });
    });

    /** @scenario The welcome screen names the single sign-on organization instead of offering workspaces */
    it("never shows it on an organization's own pages", () => {
      expect(
        joinOfferView({ decision: company, waitingOn: [], currentOrganizationId: "org_stray" }),
      ).toEqual({ kind: "nothing" });
    });
  });

  describe("given a dashboard showing one organization", () => {
    it("ignores a request for a different organization and an offer that does not name this one", () => {
      expect(
        joinOfferView({
          decision: { outcome: "ask", organizations: [globex] },
          waitingOn: [{ organizationId: "org_globex", organizationName: "Globex" }],
          currentOrganizationId: "org_acme",
        }),
      ).toEqual({ kind: "nothing" });
    });
  });

  describe("given an open offer and no request", () => {
    /** @scenario A dismissed offer reads exactly like no offer at all */
    it("offers the organizations, and a closed answer offers nothing", () => {
      expect(
        joinOfferView({
          decision: { outcome: "ask", organizations: [acme, globex] },
          waitingOn: [],
          currentOrganizationId: null,
        }),
      ).toEqual({ kind: "offer", organizations: [acme, globex] });
      expect(
        joinOfferView({
          decision: { outcome: "none" },
          waitingOn: [],
          currentOrganizationId: null,
        }),
      ).toEqual({ kind: "nothing" });
    });
  });
});
