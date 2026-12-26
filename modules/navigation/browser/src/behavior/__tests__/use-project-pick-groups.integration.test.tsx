/**
 * @vitest-environment jsdom
 * The per-team "New Project" affordance, kept even for an empty team, and whether the picker
 * lists the reader's personal project.
 */

import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The organization's Dashboards flag as its read answers it; undefined while unanswered. */
let isDashboardsOn: boolean | undefined;

vi.mock("../navigation-api.ts", () => ({
  navigationApi: {
    featureFlag: {
      isEnabledForEachOrganization: {
        useQuery: () => ({
          data:
            isDashboardsOn === undefined
              ? undefined
              : { enabledByOrganizationId: { org_1: isDashboardsOn } },
        }),
      },
    },
  },
}));

import { NavigationHostProvider } from "../../model/navigation-host.ts";
import { StubNavigationHost } from "../../testing.tsx";
import { useProjectPickGroups } from "../use-project-pick-groups.ts";

const ORGANIZATION = { id: "org_1", name: "Acme", teams: [] };

const teamWithProject = {
  id: "team_a",
  name: "Acme Engineering",
  isPersonal: false,
  ownerUserId: null,
  members: [],
  projects: [{ id: "project_1", slug: "demo", name: "Demo", isPersonal: false }],
};

const emptyTeam = {
  id: "team_empty",
  name: "New Team",
  isPersonal: false,
  ownerUserId: null,
  members: [],
  projects: [],
};

function wrapperFor(host: StubNavigationHost) {
  return ({ children }: { children: ReactNode }) => (
    <NavigationHostProvider value={host}>{children}</NavigationHostProvider>
  );
}

function renderGroups(host: StubNavigationHost) {
  return renderHook(() => useProjectPickGroups(), { wrapper: wrapperFor(host) }).result;
}

beforeEach(() => {
  isDashboardsOn = undefined;
});

describe("given a reader who may create projects", () => {
  /** @scenario The dropdown shows a per-team "Create project" button (admin-only) */
  it("marks every team's group canCreateProject", () => {
    const host = StubNavigationHost.create({
      organization: ORGANIZATION,
      organizations: [ORGANIZATION],
      openableTeams: [teamWithProject],
      permissions: ["project:create"],
    });

    const result = renderGroups(host);

    expect(result.current[0]?.team.canCreateProject).toBe(true);
  });

  /** @scenario A coding-usage signup can always create their first shared project from the workspace menu */
  it("keeps an empty team's group so its first project can be created", () => {
    const host = StubNavigationHost.create({
      organization: ORGANIZATION,
      organizations: [ORGANIZATION],
      openableTeams: [emptyTeam],
      permissions: ["project:create"],
    });

    const result = renderGroups(host);

    expect(result.current).toHaveLength(1);
    expect(result.current[0]?.team.teamId).toBe("team_empty");
    expect(result.current[0]?.projects).toEqual([]);
  });
});

describe("given a reader who may not create projects", () => {
  /** @scenario The "Create project" button is suppressed for non-admin members */
  it("marks every team's group canCreateProject false", () => {
    const host = StubNavigationHost.create({
      organization: ORGANIZATION,
      organizations: [ORGANIZATION],
      openableTeams: [teamWithProject],
      permissions: [],
    });

    const result = renderGroups(host);

    expect(result.current[0]?.team.canCreateProject).toBe(false);
  });

  /** @scenario An empty team stays hidden from members who cannot create a project on it */
  it("drops an empty team's group entirely", () => {
    const host = StubNavigationHost.create({
      organization: ORGANIZATION,
      organizations: [ORGANIZATION],
      openableTeams: [emptyTeam],
      permissions: [],
    });

    const result = renderGroups(host);

    expect(result.current).toEqual([]);
  });
});

describe("given an admin who can open colleagues' personal teams", () => {
  const personalTeamOf = (userId: string) => ({
    id: `team_personal_${userId}`,
    name: `${userId}'s Workspace`,
    isPersonal: true,
    ownerUserId: userId,
    members: [],
    projects: [{ id: `project_${userId}`, slug: userId, name: "Personal", isPersonal: true }],
  });

  const groupsWith = ({
    codingAgents,
    pathname = "/demo",
  }: {
    codingAgents: { enabled: boolean; isLoading: boolean };
    pathname?: string;
  }) => {
    const host = StubNavigationHost.create({
      organization: ORGANIZATION,
      organizations: [ORGANIZATION],
      project: teamWithProject.projects[0],
      pathname,
      openableTeams: [teamWithProject, personalTeamOf("user_admin"), personalTeamOf("user_jane")],
      permissions: ["project:create"],
      currentUserId: "user_admin",
      flags: { release_ui_ai_governance_enabled: codingAgents },
    });
    return renderGroups(host).current;
  };
  const listedTeams = (codingAgents: { enabled: boolean; isLoading: boolean }) =>
    groupsWith({ codingAgents }).map((group) => group.team.teamId);

  const ON = { enabled: true, isLoading: false };
  const OFF = { enabled: false, isLoading: false };
  const UNANSWERED = { enabled: false, isLoading: true };
  const WITH_OWN = ["team_a", "team_personal_user_admin"];

  describe("when Dashboards is on for the organization", () => {
    beforeEach(() => {
      isDashboardsOn = true;
    });

    /** @scenario My personal project is not in the LLM Ops project picker */
    it("lists no personal team while Coding agents is on", () => {
      expect(listedTeams(ON)).toEqual(["team_a"]);
    });

    /** @scenario My personal project is not in the LLM Ops project picker */
    it("lists no personal team until it is known whether Coding agents is on", () => {
      expect(listedTeams(UNANSWERED)).toEqual(["team_a"]);
    });

    /** @scenario My personal project stays in the project picker when Coding agents is off */
    it("lists only the admin's own personal team when Coding agents is off", () => {
      expect(listedTeams(OFF)).toEqual(WITH_OWN);
    });
  });

  describe.each([
    { dashboards: "off for the organization", answer: false },
    { dashboards: "not known yet", answer: undefined },
  ])("when Dashboards is $dashboards", ({ answer }) => {
    beforeEach(() => {
      isDashboardsOn = answer;
    });

    /** @scenario My personal project stays in the project picker while Dashboards is off */
    it("lists the admin's own personal team, whatever Coding agents answers", () => {
      expect([ON, OFF, UNANSWERED].map(listedTeams)).toEqual([WITH_OWN, WITH_OWN, WITH_OWN]);
    });

    /** @scenario My personal project stays in the project picker while Dashboards is off */
    it.each(["prompts", "workflows", "experiments", "simulations"])(
      "opens the personal project's own %s from that page",
      (page) => {
        const personal = groupsWith({ codingAgents: ON, pathname: `/demo/${page}` }).at(-1);

        expect(personal?.projects.map(({ href }) => href)).toEqual([`/user_admin/${page}`]);
      },
    );
  });
});
