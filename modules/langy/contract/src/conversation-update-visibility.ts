import { z } from "zod";

import { LANGY_CONVERSATION_VISIBILITY } from "./constants.ts";

/** User-scoping predicate for Langy conversation freshness broadcasts. */
const langyConversationUpdateAuthFieldsSchema = z.looseObject({
  ownerUserId: z.unknown().optional(),
  isShared: z.unknown().optional(),
  visibility: z.unknown().optional(),
});
export type LangyConversationUpdateAuthFields = z.infer<
  typeof langyConversationUpdateAuthFieldsSchema
>;

/**
 * Whether the reader may see a conversation's update. `isTeamMember` is the caller's live answer
 * (ADR-232 decision 6): a team conversation reaches its team only, its starter included once
 * they leave it; a private one its owner, or anyone while it is shared.
 */
export function canUserSeeLangyConversationUpdate(
  fields: LangyConversationUpdateAuthFields & { userId: string; isTeamMember: boolean },
): boolean {
  if (fields.visibility === LANGY_CONVERSATION_VISIBILITY.TEAM) return fields.isTeamMember;
  if (fields.isShared === true) return true;
  return (
    typeof fields.ownerUserId === "string" &&
    fields.ownerUserId.length > 0 &&
    fields.ownerUserId === fields.userId
  );
}

/** Whether a broadcast is about a team conversation, so the caller asks membership only then. */
export function isTeamLangyConversationUpdate(eventPayload: unknown): boolean {
  return parseAuthFields(eventPayload)?.visibility === LANGY_CONVERSATION_VISIBILITY.TEAM;
}

export function isLangyConversationUpdateVisibleToUser(input: {
  eventPayload: unknown;
  userId: string;
  isTeamMember: boolean;
}): boolean {
  const parsed = parseAuthFields(input.eventPayload);
  if (!parsed) return false;
  return canUserSeeLangyConversationUpdate({
    ...parsed,
    userId: input.userId,
    isTeamMember: input.isTeamMember,
  });
}

/** The broadcast's auth fields; null when it is not a JSON string, which fails closed. */
function parseAuthFields(eventPayload: unknown): LangyConversationUpdateAuthFields | null {
  if (typeof eventPayload !== "string") return null;
  try {
    return langyConversationUpdateAuthFieldsSchema.parse(JSON.parse(eventPayload));
  } catch {
    return null;
  }
}
