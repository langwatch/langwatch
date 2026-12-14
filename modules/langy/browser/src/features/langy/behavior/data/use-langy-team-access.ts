import { useFeatureFlag } from "@langwatch/feature-flag-client";
import { FrontendFlags, NOT_TARGETED } from "@langwatch/feature-flag-contract";
import type { LangyTeamMemberDto } from "@langwatch/langy-contract";

import { api } from "../../../../behavior/langy-api.ts";
import { useLangyStore } from "../../../../behavior/langy.store.ts";
import { useOrganizationTeamProject } from "../../../../behavior/use-organization-team-project.ts";

export interface LangyTeamAccess {
  /** The server said this person may start team conversations in the open project. */
  canTeam: boolean;
  /** The team's faces; empty unless `canTeam`. */
  members: LangyTeamMemberDto[];
  /** The server has answered, or failed to; before either the panel draws no Team chrome. */
  isSettled: boolean;
  /** The server has answered: only an answer may settle which conversation Langy opens on. */
  isAnswered: boolean;
  /** The read is on its way. */
  isLoading: boolean;
  /** `release_langy_team_enabled` is on here; false while that flag is still loading. */
  isReleased: boolean;
  /** `release_langy_team_enabled` has not answered yet; a first message waits for it. */
  isReleaseLoading: boolean;
  /** The project's most recent team conversation the reader can read; null when there is none. */
  latestTeamConversationId: string | null;
}

const NO_MEMBERS: LangyTeamMemberDto[] = [];

/**
 * Whether team conversations are on offer in the open project, read from `langy.teamAccess`.
 * The server decides (release, project kind, membership, ADR-232); this hook never derives it,
 * and an unanswered or failed read is no team, so team chrome never shows by mistake.
 */
export function useLangyTeamAccess(): LangyTeamAccess {
  const { project, organization } = useOrganizationTeamProject();
  // The panel stays mounted while closed; opening it arms the read, as the recents list does.
  const isOpen = useLangyStore((s) => s.isOpen);
  const query = api.langy.teamAccess.useQuery(
    { projectId: project?.id ?? "" },
    { enabled: !!project?.id && isOpen, staleTime: 60_000 },
  );
  const release = useFeatureFlag(FrontendFlags.release_langy_team_enabled, {
    projectId: project?.id ?? NOT_TARGETED,
    organizationId: organization?.id ?? NOT_TARGETED,
  });

  return {
    canTeam: query.data?.canTeam ?? false,
    members: query.data?.members ?? NO_MEMBERS,
    isSettled: query.isSuccess || query.isError,
    isAnswered: query.isSuccess,
    isLoading: query.isLoading,
    isReleased: release.enabled,
    isReleaseLoading: release.isLoading,
    latestTeamConversationId: query.data?.latestTeamConversationId ?? null,
  };
}
