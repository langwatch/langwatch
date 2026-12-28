/** Spec: modules/data-privacy/specs/pii-names-need-price.feature */
import { PLATFORM_DEFAULT_DATA_PRIVACY } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import { widerPiiOf } from "../names-stop-hidden.ts";

const withLevel = (level: "essential" | "strict") => ({
  ...PLATFORM_DEFAULT_DATA_PRIVACY,
  pii: { ...PLATFORM_DEFAULT_DATA_PRIVACY.pii, level },
});

const widerOfProject = ({
  organization,
  team,
}: {
  organization: "essential" | "strict";
  team: "essential" | "strict";
}) =>
  widerPiiOf({
    scope: { scopeType: "PROJECT", scopeId: "project-1" },
    stored: undefined,
    snapshot: {
      effectiveOrganization: withLevel(organization),
      effectiveTeam: withLevel(team),
      effectiveTeams: {},
      effectiveProjects: {},
      available: { organization: null, teams: [], projects: [], departments: [] },
    },
  });

describe("widerPiiOf", () => {
  /** @scenario "Under a rule that hides names already no price is asked" */
  it.each([
    { organization: "strict" as const, team: "essential" as const },
    { organization: "essential" as const, team: "strict" as const },
  ])("hides names for a project under $organization, its team on $team", (levels) => {
    expect(widerOfProject(levels)?.level).toBe("strict");
  });
});
