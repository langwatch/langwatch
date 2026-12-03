import { sharedTeams } from "../model/shared-teams.ts";
import { api } from "./organization-api.ts";

/**
 * The organization's shared teams and their project names, off the shell's scope graph. An
 * administrator's graph holds every member's personal workspace too; no picker offers one.
 */
export function useOrganizationTeams({ organizationId }: { organizationId: string | undefined }) {
  const graph = api.organization.getScopeGraph.useQuery({});
  const teams = graph.data?.find((candidate) => candidate.id === organizationId)?.teams;
  return teams ? sharedTeams(teams) : undefined;
}
