/**
 * A personal workspace is its owner's alone: pickers that place a role or a project offer the
 * organization's shared teams only. The server refuses a role or a new project there anyway.
 */
export function sharedTeams<T extends { isPersonal?: boolean }>(teams: readonly T[]): T[] {
  return teams.filter((team) => !team.isPersonal);
}

/** The one line the team list shows for the personal workspaces it leaves out. */
export function personalWorkspacesLine(count: number): string | null {
  if (count <= 0) return null;
  const subject = count === 1 ? "1 personal workspace" : `${count} personal workspaces`;
  return `${subject}, one for each member who opened LangWatch. Each person manages their own, and it is archived when they leave the organization.`;
}
