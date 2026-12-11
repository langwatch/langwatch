import {
  LANGY_CONVERSATION_ACCESS,
  type LangyConversationListItemDto,
} from "@langwatch/langy-contract";

import { api } from "../../../../behavior/langy-api.ts";
import { useOrganizationTeamProject } from "../../../../behavior/use-organization-team-project.ts";

/**
 * Lost team access closes a team chat (ADR-232): the detail read decides, the list row until then.
 * Spec: specs/langy/team-conversation.feature
 * (A team conversation shows as closed to someone who lost access)
 */
export function useLangyConversationClosed({
  conversationId,
  conversations,
}: {
  conversationId: string | null;
  conversations: readonly Pick<LangyConversationListItemDto, "id" | "access">[];
}): boolean {
  const { project } = useOrganizationTeamProject();
  const detail = api.langy.detail.useQuery(
    { projectId: project?.id ?? "", conversationId: conversationId ?? "" },
    { enabled: !!project?.id && !!conversationId },
  );
  if (!conversationId) return false;

  const listed = conversations.find(({ id }) => id === conversationId);
  const access = detail.data?.access ?? listed?.access;
  return access === LANGY_CONVERSATION_ACCESS.CLOSED;
}
