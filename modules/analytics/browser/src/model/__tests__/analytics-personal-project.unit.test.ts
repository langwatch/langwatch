/**
 * Whether the project on screen is a person's own.
 * @see modules/dashboard/specs/dashboards-v2.feature
 */

import { describe, expect, it } from "vitest";

import {
  isPersonalProject,
  projectWorkspace,
  type AnalyticsScopeGraph,
} from "../analytics-personal-project.ts";

const GRAPH: AnalyticsScopeGraph = [
  {
    teams: [
      { isPersonal: true, projects: [{ id: "project-mine", slug: "mine", name: "Mine" }] },
      { isPersonal: false, projects: [{ id: "project-team", slug: "team", name: "Team" }] },
    ],
  },
];

describe("isPersonalProject", () => {
  /** @scenario "A personal project's Analytics reads keep Langy's turns" */
  it("is true for the project of a personal workspace", () => {
    expect(isPersonalProject({ graph: GRAPH, projectId: "project-mine" })).toBe(true);
  });

  /** @scenario "A personal project's Analytics reads keep Langy's turns" */
  it.each([
    { given: "a team's project", graph: GRAPH, projectId: "project-team" },
    { given: "a project the graph does not name", graph: GRAPH, projectId: "project-other" },
    { given: "a graph that has not arrived", graph: [], projectId: "project-mine" },
    { given: "no project in scope", graph: GRAPH, projectId: undefined },
  ])("is false for $given", ({ graph, projectId }) => {
    expect(isPersonalProject({ graph, projectId })).toBe(false);
  });
});

describe("projectWorkspace", () => {
  /** @scenario "The Dashboards library never stores a Project board in a personal project" */
  it.each([
    { given: "a personal workspace's project", projectId: "project-mine", is: "personal" },
    { given: "a team's project", projectId: "project-team", is: "team" },
    // The graph holds every team the reader may open, so one it omits is no personal reach.
    { given: "a project the graph does not name", projectId: "project-other", is: "team" },
  ])("is $is for $given", ({ projectId, is }) => {
    expect(projectWorkspace({ graph: GRAPH, projectId })).toBe(is);
  });

  /** @scenario "New dashboard says so when it cannot check where a board may be made" */
  it("is unknown until the graph arrives", () => {
    expect(projectWorkspace({ graph: undefined, projectId: "project-mine" })).toBe("unknown");
  });
});
