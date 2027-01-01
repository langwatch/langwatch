/** Spec: modules/data-privacy/specs/pii-names-need-price.feature */
import { PLATFORM_DEFAULT_DATA_PRIVACY } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import { isEndOfHidingNames, stopsHidingNames, widerPiiOf } from "../names-stop-hidden.ts";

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

describe("stopsHidingNames", () => {
  /** @scenario "A new rule for personal projects over a rule that hides no names does not warn" */
  it.each<{ ordinary: Level; after: Level; stops: boolean }>([
    { ordinary: "essential", after: "essential", stops: false },
    { ordinary: "essential", after: "strict", stops: false },
    { ordinary: "strict", after: "essential", stops: true },
  ])(
    "is $stops for a new personal rule on $after over an ordinary one on $ordinary",
    ({ ordinary, after, stops }) => {
      const scope = { scopeType: "DEPARTMENT", scopeId: "department-1" } as const;
      expect(
        stopsHidingNames({
          scope: { ...scope, personalOnly: true },
          after: withLevel(after).pii,
          snapshot: {
            rules: [{ ...scope, name: "Sales", personalOnly: false, config: withLevel(ordinary) }],
            effectiveOrganization: withLevel("essential"),
            effectiveTeam: withLevel("essential"),
            effectiveTeams: {},
            effectiveProjects: {},
            available: { organization: null, teams: [], projects: [], departments: [] },
          },
        }),
      ).toBe(stops);
    },
  );
});

describe("isEndOfHidingNames", () => {
  const scopes = ["project-1", "project-2"].map(
    (scopeId) => ({ scopeType: "PROJECT", scopeId }) as const,
  );
  const rules = scopes.map((scope) => ({
    ...scope,
    name: scope.scopeId,
    personalOnly: false,
    config: withLevel("strict"),
  }));

  /** @scenario "Self-hosted without a license the page warns before the last rule stops hiding names" */
  it.each<{ what: string; picked: number; rulesHidingNames?: number; ends: boolean }>([
    { what: "one of two rules", picked: 1, rulesHidingNames: 2, ends: false },
    { what: "both rules in one save", picked: 2, rulesHidingNames: 2, ends: true },
    { what: "both while a third is out of sight", picked: 2, rulesHidingNames: 3, ends: false },
    { what: "both while the count is unknown", picked: 2, ends: false },
  ])("is $ends for $what", ({ picked, rulesHidingNames, ends }) => {
    const snapshot = { rules, rulesHidingNames };
    expect(isEndOfHidingNames({ scopes: scopes.slice(0, picked), snapshot })).toBe(ends);
  });

  /** @scenario "A rule left on something archived changes no warning" */
  it.each([
    { what: "it and the last rule in use", picked: [0, 1], rulesHidingNames: 1, ends: true },
    { what: "it alone while another is in use", picked: [1], rulesHidingNames: 1, ends: false },
    { what: "it alone while none is in use", picked: [1], rulesHidingNames: 0, ends: false },
  ])(
    "with a rule on something archived is $ends for $what",
    ({ picked, rulesHidingNames, ends }) => {
      const [inUse, left] = rules;
      const snapshot = {
        rules: [inUse!, { ...left!, hidesNamesNowhere: true as const }],
        rulesHidingNames,
      };
      const stopping = picked.map((index) => scopes[index]!);
      expect(isEndOfHidingNames({ scopes: stopping, snapshot })).toBe(ends);
    },
  );
});
