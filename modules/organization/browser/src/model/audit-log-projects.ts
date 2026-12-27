/** Which projects an audit row names: its one, or all that a personal-projects look covered. */

import type { EnrichedAuditLog } from "@langwatch/organization-contract";

export type AuditProject = Readonly<{ id: string; name: string }>;

const MISSING_PROJECT_NAME = "A project no longer here";

/** A look can cover thousands of projects, and a spreadsheet cell holds 32K characters. */
const CSV_PROJECTS_CAP = 20;

/**
 * The page's own name for a project comes first, since it calls a personal one after its owner.
 * `projectLabel` answers the id itself for a project the page does not list.
 */
export function auditProjects({
  log: { projectId, projects },
  projectLabel,
}: {
  log: Pick<EnrichedAuditLog, "projectId" | "projects">;
  projectLabel: (projectId: string) => string;
}): AuditProject[] {
  if (projectId) return [{ id: projectId, name: projectLabel(projectId) }];
  return (projects ?? []).map(({ id, name }) => {
    const label = projectLabel(id);
    return { id, name: label === id ? (name ?? MISSING_PROJECT_NAME) : label };
  });
}

/** One line for the table: the one project's name, "3 projects", or null when none is recorded. */
export function auditProjectsText(projects: readonly AuditProject[]): string | null {
  if (projects.length > 1) return `${projects.length} projects`;
  return projects[0]?.name ?? null;
}

/** A look's projects in one report cell: the first 20 by name, then how many more. */
export function auditProjectsCsvCell(
  projects: readonly Readonly<{ name: string | null }>[],
): string {
  const named = projects
    .slice(0, CSV_PROJECTS_CAP)
    .map(({ name }) => name ?? MISSING_PROJECT_NAME)
    .join(", ");
  const more = projects.length - CSV_PROJECTS_CAP;
  return more > 0 ? `${named}, and ${more} more` : named;
}
