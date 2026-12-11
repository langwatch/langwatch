import {
  LANGY_CONVERSATION_ACCESS,
  LANGY_CONVERSATION_VISIBILITY,
  type LangyConversationListItemDto,
} from "@langwatch/langy-contract";

import { api } from "../../../../behavior/langy-api.ts";
import { useOrganizationTeamProject } from "../../../../behavior/use-organization-team-project.ts";

/**
 * Lost team access closes a team chat (ADR-232): the detail read decides, the list row until then.
 * Only team chats close, so it reads a listed team row, or an unlisted one while team is on offer;
 * with team Langy off nothing new is asked. Spec: specs/langy/team-conversation.feature
 */
export function useLangyConversationClosed({
  conversationId,
  conversations,
  canTeam,
}: {
  conversationId: string | null;
  conversations: readonly Pick<LangyConversationListItemDto, "id" | "access" | "visibility">[];
  /** The server's `teamAccess` answer: team conversations are on offer to this person here. */
  canTeam: boolean;
}): boolean {
  const { project } = useOrganizationTeamProject();
  const listed = conversationId ? conversations.find(({ id }) => id === conversationId) : undefined;
  const mayBeTeam = listed ? listed.visibility === LANGY_CONVERSATION_VISIBILITY.TEAM : canTeam;
  const detail = api.langy.detail.useQuery(
    { projectId: project?.id ?? "", conversationId: conversationId ?? "" },
    { enabled: !!project?.id && !!conversationId && mayBeTeam },
  );
  if (!conversationId) return false;

  const access = detail.data?.access ?? listed?.access;
  return access === LANGY_CONVERSATION_ACCESS.CLOSED;
}
