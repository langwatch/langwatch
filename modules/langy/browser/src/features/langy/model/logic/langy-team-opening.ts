import {
  LANGY_CONVERSATION_ACCESS,
  LANGY_CONVERSATION_VISIBILITY,
  type LangyConversationListItemDto,
  type LangyConversationVisibility,
} from "@langwatch/langy-contract";

type OpeningCandidate = Pick<
  LangyConversationListItemDto,
  "id" | "visibility" | "access" | "lastActivityAtMs"
>;

/**
 * The team conversation Langy opens on: the most recently active one the reader can still read
 * (ADR-232, decision 10). Null when the list holds none.
 * Spec: specs/langy/team-conversation.feature
 */
export function latestOpenTeamConversation<T extends OpeningCandidate>(
  conversations: readonly T[],
): T | null {
  let latest: T | null = null;
  for (const conversation of conversations) {
    if (conversation.visibility !== LANGY_CONVERSATION_VISIBILITY.TEAM) continue;
    if (conversation.access === LANGY_CONVERSATION_ACCESS.CLOSED) continue;
    if (!latest || conversation.lastActivityAtMs > latest.lastActivityAtMs) latest = conversation;
  }
  return latest;
}

/**
 * Whether the open conversation is team or private, or null when the panel cannot know yet.
 * A new chat is what the draft will become; a chat this tab just started and the list has not
 * caught up with is still what its draft was; any other chat is what the list says it is.
 */
export function openConversationVisibility({
  activeConversationId,
  conversations,
  isStartedHere,
  draftVisibility,
}: {
  activeConversationId: string | null;
  conversations: readonly Pick<LangyConversationListItemDto, "id" | "visibility">[];
  isStartedHere: boolean;
  draftVisibility: LangyConversationVisibility;
}): LangyConversationVisibility | null {
  if (!activeConversationId) return draftVisibility;
  const listed = conversations.find(({ id }) => id === activeConversationId);
  if (listed) return listed.visibility;
  return isStartedHere ? draftVisibility : null;
}
