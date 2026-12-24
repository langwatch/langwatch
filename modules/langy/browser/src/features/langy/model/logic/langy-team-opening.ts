import {
  LANGY_CONVERSATION_VISIBILITY,
  type LangyConversationListItemDto,
  type LangyConversationVisibility,
} from "@langwatch/langy-contract";

/**
 * Whether the open conversation is team or private, or null when the panel cannot know yet.
 * A new chat is what the draft will become; any other chat is what the list, then its detail
 * read, says it is; a chat this tab just started that neither knows yet is what it was sent as.
 */
export function openConversationVisibility({
  activeConversationId,
  conversations,
  detailVisibility,
  startedVisibility,
  draftVisibility,
}: {
  activeConversationId: string | null;
  conversations: readonly Pick<LangyConversationListItemDto, "id" | "visibility">[];
  /** The open chat's detail read, for a chat the list does not hold; null until it answers. */
  detailVisibility: LangyConversationVisibility | null;
  /** What this tab sent the open chat as, while the list and detail do not know it yet. */
  startedVisibility: LangyConversationVisibility | null;
  draftVisibility: LangyConversationVisibility;
}): LangyConversationVisibility | null {
  if (!activeConversationId) return draftVisibility;
  const listed = conversations.find(({ id }) => id === activeConversationId);
  if (listed) return listed.visibility;
  if (detailVisibility) return detailVisibility;
  return startedVisibility;
}

/**
 * What the header wears: the Team marker with faces, the bare Team chip of a closed team chat
 * (the reader is off the team), or nothing.
 */
export type LangyTeamMarkerKind = "members" | "chip" | null;

/** A closed chat wears the chip; a team chat wears the marker once team access has answered. */
export function langyTeamMarkerOf({
  isClosed,
  isSettled,
  visibility,
}: {
  isClosed: boolean;
  /** `teamAccess` has answered, so team chrome may show. */
  isSettled: boolean;
  visibility: LangyConversationVisibility | null;
}): LangyTeamMarkerKind {
  if (isClosed) return "chip";
  if (isSettled && visibility === LANGY_CONVERSATION_VISIBILITY.TEAM) return "members";
  return null;
}
