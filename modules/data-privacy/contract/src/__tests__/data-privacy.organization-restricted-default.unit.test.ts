/**
 * An organization-wide restriction with narrower grants back, resolved per project and read
 * by a viewer. Spec: modules/data-privacy/specs/organization-restricted-default.feature
 */
import { describe, expect, it } from "vitest";

import { resolveDataPrivacy } from "../data-privacy.resolution.ts";
import type { DataPrivacyConfig, DataPrivacyRow, DataPrivacyScopeFacts } from "../data-privacy.ts";
import { isContentVisible, type ViewerFacts } from "../data-privacy.visibility.ts";

const helpdesk: DataPrivacyScopeFacts = {
  organizationId: "acme",
  teamId: "support",
  projectId: "helpdesk",
  departmentId: null,
  isPersonal: false,
};
const webApp: DataPrivacyScopeFacts = { ...helpdesk, teamId: "platform", projectId: "web-app" };

const plainMember: ViewerFacts = {
  isAdmin: false,
  isMember: true,
  isMemberRole: true,
  isViewer: false,
  isProjectOwner: false,
  groupIds: [],
};

function rule(
  scopeType: DataPrivacyRow["scopeType"],
  scopeId: string,
  config: DataPrivacyConfig,
): DataPrivacyRow {
  return { scopeType, scopeId, personalOnly: false, config };
}

const restrictTo = (audience: NonNullable<DataPrivacyConfig["categories"]>["input"]) => ({
  categories: { input: audience, output: audience },
});

const ADMINS_ONLY = rule(
  "ORGANIZATION",
  "acme",
  restrictTo({ disposition: "restrict", audience: { admins: true } }),
);
const SUPPORT_GRANT = rule(
  "TEAM",
  "support",
  restrictTo({ disposition: "restrict", audience: { allMembers: true } }),
);

describe("an organization that restricts captured content by default", () => {
  describe("given only the organization rule", () => {
    /** @scenario "An organization rule restricts input and output in every project" */
    it("restricts input and output to admins in every project", () => {
      for (const facts of [helpdesk, webApp]) {
        const resolved = resolveDataPrivacy({ rows: [ADMINS_ONLY], facts });

        for (const category of [resolved.categories.input, resolved.categories.output]) {
          expect(category.disposition).toBe("restrict");
          expect(category.audience).toMatchObject({ admins: true, allMembers: false });
        }
      }
    });
  });

  describe("given a team rule that grants the content back", () => {
    /** @scenario "A team rule grants restricted content back to its members" */
    it("opens it to all members of that team's projects only", () => {
      const rows = [ADMINS_ONLY, SUPPORT_GRANT];
      const inHelpdesk = resolveDataPrivacy({ rows, facts: helpdesk });
      const inWebApp = resolveDataPrivacy({ rows, facts: webApp });

      expect(inHelpdesk.categories.input.audience.allMembers).toBe(true);
      expect(inHelpdesk.categories.output.audience.allMembers).toBe(true);
      expect(inWebApp.categories.input.audience).toMatchObject({ admins: true, allMembers: false });
      expect(inWebApp.categories.output.audience).toMatchObject({
        admins: true,
        allMembers: false,
      });
      expect(isContentVisible(inHelpdesk.categories.input, plainMember)).toBe(true);
      expect(isContentVisible(inWebApp.categories.input, plainMember)).toBe(false);
    });
  });

  describe("given a project rule under the team grant", () => {
    /** @scenario "A project rule narrows its team's grant again" */
    it("narrows the project to the group it names", () => {
      const rows = [
        ADMINS_ONLY,
        SUPPORT_GRANT,
        rule("PROJECT", "helpdesk", {
          categories: { input: { disposition: "restrict", audience: { groupIds: ["security"] } } },
        }),
      ];

      const resolved = resolveDataPrivacy({ rows, facts: helpdesk });

      expect(resolved.categories.input.audience).toMatchObject({
        admins: false,
        allMembers: false,
        groupIds: ["security"],
      });
      expect(isContentVisible(resolved.categories.input, plainMember)).toBe(false);
      expect(
        isContentVisible(resolved.categories.input, { ...plainMember, groupIds: ["security"] }),
      ).toBe(true);
    });
  });

  describe("given a team rule that sets only another control", () => {
    /** @scenario "A team rule that sets another control leaves the organization restriction in place" */
    it("keeps the organization's restriction on the content", () => {
      const rows = [ADMINS_ONLY, rule("TEAM", "support", { pii: { level: "strict" } })];

      const resolved = resolveDataPrivacy({ rows, facts: helpdesk });

      expect(resolved.pii.level).toBe("strict");
      expect(resolved.categories.input.disposition).toBe("restrict");
      expect(resolved.categories.input.audience).toMatchObject({ admins: true, allMembers: false });
    });
  });
});
