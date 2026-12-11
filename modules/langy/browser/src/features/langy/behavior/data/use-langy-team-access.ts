import type { LangyTeamMemberDto } from "@langwatch/langy-contract";

import { api } from "../../../../behavior/langy-api.ts";
import { useLangyStore } from "../../../../behavior/langy.store.ts";
import { useOrganizationTeamProject } from "../../../../behavior/use-organization-team-project.ts";

export interface LangyTeamAccess {
  /** The server said this person may start team conversations in the open project. */
  canTeam: boolean;
  /** The team's faces; empty unless `canTeam`. */
  members: LangyTeamMemberDto[];
  /** The server has answered; before it does the panel draws no Team chrome at all. */
  isSettled: boolean;
  /** The read is on its way, so a new chat's first send waits to start as the right kind. */
  isLoading: boolean;
}

const NO_MEMBERS: LangyTeamMemberDto[] = [];

/**
 * Whether team conversations are on offer in the open project, read from `langy.teamAccess`.
 * The server decides (release, project kind, membership, ADR-232); this hook never derives it,
 * and an unanswered or failed read is no team, so team chrome never shows by mistake.
 */
export function useLangyTeamAccess(): LangyTeamAccess {
  const { project } = useOrganizationTeamProject();
  // The panel stays mounted while closed; opening it arms the read, as the recents list does.
  const isOpen = useLangyStore((s) => s.isOpen);
  const query = api.langy.teamAccess.useQuery(
    { projectId: project?.id ?? "" },
    { enabled: !!project?.id && isOpen, staleTime: 60_000 },
  );

  return {
    canTeam: query.data?.canTeam ?? false,
    members: query.data?.members ?? NO_MEMBERS,
    isSettled: query.isSuccess || query.isError,
    isLoading: query.isLoading,
  };
}
