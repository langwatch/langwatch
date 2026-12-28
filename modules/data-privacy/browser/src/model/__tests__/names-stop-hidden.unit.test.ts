/** Spec: modules/data-privacy/specs/pii-names-need-price.feature */
import { PLATFORM_DEFAULT_DATA_PRIVACY } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import { widerPiiOf } from "../names-stop-hidden.ts";

type Level = "essential" | "strict" | "custom";

const withLevel = (level: Level) => ({
  ...PLATFORM_DEFAULT_DATA_PRIVACY,
  pii: {
    ...PLATFORM_DEFAULT_DATA_PRIVACY.pii,
    level,
    ...(level === "custom" && { entities: ["PERSON"] }),
  },
});

const widerOfProject = ({ organization, team }: { organization: Level; team: Level }) =>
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
  it.each<{ organization: Level; team: Level; wider: Level }>([
    { organization: "strict", team: "essential", wider: "strict" },
    { organization: "essential", team: "strict", wider: "strict" },
    { organization: "custom", team: "strict", wider: "strict" },
    { organization: "strict", team: "custom", wider: "strict" },
    { organization: "custom", team: "essential", wider: "custom" },
  ])("is $wider for a project under $organization, its team on $team", ({ wider, ...levels }) => {
    expect(widerOfProject(levels)?.level).toBe(wider);
  });
});
