/** The slice of `organization.getScopeGraph` that says whose workspace a project sits in. */
export type AnalyticsScopeGraph = readonly {
  teams: readonly {
    isPersonal: boolean;
    projects: readonly { id: string }[];
  }[];
}[];

/** Whether the team holding the project is a personal workspace; false until the graph names it. */
export function isPersonalProject({
  graph,
  projectId,
}: {
  graph: AnalyticsScopeGraph;
  projectId: string | undefined;
}): boolean {
  if (projectId === undefined) return false;
  return graph
    .flatMap((organization) => organization.teams)
    .some((team) => team.isPersonal && team.projects.some((project) => project.id === projectId));
}

/** Whose workspace a project sits in, as far as the scope graph has said. */
export type ProjectWorkspace = "personal" | "team" | "unknown";

/**
 * The project's workspace; "unknown" until the graph arrives. The graph holds every team the
 * reader may open, so a personal project they reach is always in it: one it omits is a team's.
 */
export function projectWorkspace({
  graph,
  projectId,
}: {
  graph: AnalyticsScopeGraph | undefined;
  projectId: string | undefined;
}): ProjectWorkspace {
  if (graph === undefined || projectId === undefined) return "unknown";
  const team = graph
    .flatMap((organization) => organization.teams)
    .find((candidate) => candidate.projects.some((project) => project.id === projectId));
  return team?.isPersonal ? "personal" : "team";
}
