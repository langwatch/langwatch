import type {
  LangyPanelCall,
  LangyTeamAccessDto,
  langyProjectInputSchema,
} from "@langwatch/langy-contract";
import { AggregateProjectIsReadOnlyError } from "@langwatch/project-contract";

import type { LangyTeamAccessService } from "../../../services/langy-team-access.service.ts";

const NO_TEAM: LangyTeamAccessDto = { canTeam: false, members: [] };

/**
 * Team only for a member where team Langy is released: a personal or aggregate project, a lite
 * member and anyone off the team read as no team, so the browser never derives scope itself.
 */
export async function resolveLangyPanelTeamAccess({
  teamAccess,
  input,
}: {
  teamAccess: Pick<LangyTeamAccessService, "isTeamMember" | "findTeamMembers"> | undefined;
  input: LangyPanelCall<typeof langyProjectInputSchema>;
}): Promise<LangyTeamAccessDto> {
  if (!teamAccess) return NO_TEAM;

  const asked = { projectId: input.projectId, userId: input.caller.userId };
  const isMember = await teamAccess.isTeamMember(asked).catch((error: unknown) => {
    if (AggregateProjectIsReadOnlyError.is(error)) return false;
    throw error;
  });
  if (!isMember) return NO_TEAM;

  return { canTeam: true, members: await teamAccess.findTeamMembers(asked) };
}
