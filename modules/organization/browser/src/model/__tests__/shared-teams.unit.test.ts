import { describe, expect, it } from "vitest";

import { personalWorkspacesLine, sharedTeams } from "../shared-teams.ts";

describe("sharedTeams", () => {
  describe("given an administrator's scope graph holding shared teams and personal workspaces", () => {
    /** @scenario Pickers that place a role or a project offer shared teams only */
    it("offers only the shared teams", () => {
      const teams = [
        { id: "team_support", name: "Support", isPersonal: false },
        { id: "personal_ana", name: "Ana Ruiz's Workspace", isPersonal: true },
        { id: "team_platform", name: "Platform", isPersonal: false },
        { id: "personal_ben", name: "Ben Okafor's Workspace", isPersonal: true },
      ];

      expect(sharedTeams(teams).map((team) => team.id)).toEqual(["team_support", "team_platform"]);
    });
  });
});

describe("personalWorkspacesLine", () => {
  /** @scenario The team list says how many personal workspaces it leaves out */
  it("says how many personal workspaces there are and that each person manages their own", () => {
    expect(personalWorkspacesLine(48)).toBe(
      "48 personal workspaces, one for each member who opened LangWatch. Each person manages their own, and it is archived when they leave the organization.",
    );
    expect(personalWorkspacesLine(1)).toMatch(/^1 personal workspace, /);
  });

  /** @scenario The team list says how many personal workspaces it leaves out */
  it("shows no line when there are none", () => {
    expect(personalWorkspacesLine(0)).toBeNull();
  });
});
