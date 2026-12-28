import type { ProjectWithTeam } from "@langwatch/project-contract";

/** The organisation and team a project's spend is debited against: its team's, never another. */
export function spendAttributionOf(project: Pick<ProjectWithTeam, "team">): {
  organizationId: string;
  teamId: string;
} {
  return { organizationId: project.team.organizationId, teamId: project.team.id };
}
