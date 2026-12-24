import {
  LANGY_CONVERSATION_ACCESS,
  langyConversationStatusSchema,
  type LangyConversationDetail,
  type LangyConversationDetailDto,
  type LangyConversationListItem,
  type LangyConversationListItemDto,
  type LangyTeamAccessDto,
} from "@langwatch/langy-contract";

export function toListItemDto(item: LangyConversationListItem): LangyConversationListItemDto {
  return {
    id: item.id,
    title: item.title,
    isShared: item.isShared,
    isOwn: item.isOwn,
    origin: item.origin,
    visibility: item.visibility,
    access: item.access,
    messageCount: item.messageCount,
    lastActivityAtMs: item.lastActivityAt.epochMilliseconds,
  };
}

/**
 * The fold status is a free string column: an unexpected value reads as active. A closed
 * conversation's status is the team's (ADR-232 d7), so it carries none.
 */
export function toDetailDto(detail: LangyConversationDetail): LangyConversationDetailDto {
  const item = toListItemDto(detail);
  if (detail.access === LANGY_CONVERSATION_ACCESS.CLOSED) return item;
  return { ...item, status: langyConversationStatusSchema.catch("active").parse(detail.status) };
}

/** The panel's answer for anyone who cannot start a team conversation, whatever the reason. */
export function noLangyTeamAccess(): LangyTeamAccessDto {
  return { canTeam: false, members: [], membersTruncated: false, latestTeamConversationId: null };
}

export function isPart(part: unknown): part is Record<string, unknown> {
  return typeof part === "object" && part !== null && !Array.isArray(part);
}
