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
 * Whether the opening is settled `today`: only a marker set on the same local calendar day
 * counts, so a tab left open overnight opens on the latest team conversation again.
 * Spec: specs/langy/team-conversation.feature (the next-day and browser-session scenarios)
 */
export function isLangyOpeningSettled({
  settledOn,
  today,
}: {
  /** The local day (`YYYY-MM-DD`) the session last settled the opening; null when never. */
  settledOn: string | null;
  today: string;
}): boolean {
  return settledOn === today;
}

/**
 * The session settled the opening on an earlier day, so the first open today chooses again.
 * A session that never settled it (or a tab that refuses to remember) is not "earlier".
 */
export function isLangyOpeningFromEarlierDay({
  settledOn,
  today,
}: {
  settledOn: string | null;
  today: string;
}): boolean {
  return settledOn !== null && settledOn !== today;
}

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
 * A new chat is what the draft will become; any other chat is what the list, then its detail
 * read, says it is; a chat this tab just started that neither knows yet is what its draft was.
 */
export function openConversationVisibility({
  activeConversationId,
  conversations,
  detailVisibility,
  isStartedHere,
  draftVisibility,
}: {
  activeConversationId: string | null;
  conversations: readonly Pick<LangyConversationListItemDto, "id" | "visibility">[];
  /** The open chat's detail read, for a chat the list does not hold; null until it answers. */
  detailVisibility: LangyConversationVisibility | null;
  isStartedHere: boolean;
  draftVisibility: LangyConversationVisibility;
}): LangyConversationVisibility | null {
  if (!activeConversationId) return draftVisibility;
  const listed = conversations.find(({ id }) => id === activeConversationId);
  if (listed) return listed.visibility;
  if (detailVisibility) return detailVisibility;
  return isStartedHere ? draftVisibility : null;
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
