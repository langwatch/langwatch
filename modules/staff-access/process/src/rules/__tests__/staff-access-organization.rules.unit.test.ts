/** @see modules/staff-access/specs/staff-access-functions-providers.feature */
import { describe, expect, it } from "vitest";

import { organizationNamed } from "../staff-access-organization.rules.ts";

const ACME = { id: "org_acme", slug: "acme", name: "ACME" };
const GLOBEX = { id: "org_globex", slug: "globex-a1b2", name: "Globex" };
const PERSONAL = { id: "org_personal", slug: "langwatch", name: "Personal" };
const COMPANY = { id: "org_company", slug: "langwatch-c3d4", name: "LangWatch" };

describe("organizationNamed", () => {
  describe("when only one organization is named by the query", () => {
    /** @scenario "An organization named by its exact name alone resolves to it" */
    it("resolves a name, ignoring case", () => {
      expect(organizationNamed({ query: "globex", summaries: [ACME, GLOBEX] })).toBe(GLOBEX);
    });

    it("resolves a slug", () => {
      expect(organizationNamed({ query: "acme", summaries: [ACME, GLOBEX] })).toBe(ACME);
    });
  });

  describe("when one organization has the slug and another the name", () => {
    it("refuses with both as candidates", () => {
      let refused: unknown;
      try {
        organizationNamed({ query: "langwatch", summaries: [PERSONAL, COMPANY, ACME] });
      } catch (error) {
        refused = error;
      }

      expect(refused).toMatchObject({
        code: "organization_ambiguous",
        meta: {
          candidates: [
            { id: PERSONAL.id, slug: PERSONAL.slug, name: PERSONAL.name },
            { id: COMPANY.id, slug: COMPANY.slug, name: COMPANY.name },
          ],
        },
      });
    });
  });

  describe("when nothing answers to the query", () => {
    it("refuses as not found", () => {
      expect(() => organizationNamed({ query: "nope", summaries: [ACME] })).toThrow(
        expect.objectContaining({ code: "not_found" }),
      );
    });
  });
});
