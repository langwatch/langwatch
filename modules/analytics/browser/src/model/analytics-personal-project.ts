/** The slice of `organization.getScopeGraph` naming each project and whose workspace it is. */
export type AnalyticsScopeGraph = readonly {
  /** The organization's id; absent from a narrowed test graph. */
  id?: string;
  /** Its address name and its name; absent from a narrowed test graph. */
  slug?: string;
  name?: string;
  teams: readonly {
    isPersonal: boolean;
    /** The member whose personal team this is, else null; absent from a narrowed test graph. */
    personalOf?: string | null;
    projects: readonly { id: string; slug: string; name: string }[];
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

/**
 * The member's own personal project in the organization, where their coding agents' data is;
 * null when they have none there. An admin also sees other members' personal teams: never those.
 */
export function personalProjectOf({
  graph,
  organizationId,
  userId,
}: {
  graph: AnalyticsScopeGraph;
  organizationId: string | undefined;
  userId: string | undefined;
}): string | null {
  if (userId === undefined) return null;
  const team = graph
    .filter((organization) => organization.id === organizationId)
    .flatMap((organization) => organization.teams)
    .find((candidate) => candidate.isPersonal && candidate.personalOf === userId);
  return team?.projects[0]?.id ?? null;
}
