/**
 * One member's state on a team insight as the team's reactions read it (ADR-006, decision 14).
 * Pure: the same state reads the same reaction.
 */

import type { InsightReaction, InsightReactionKind } from "@langwatch/insight-contract";

import type { InsightReaderState } from "../eventing/insight-reader.projection.ts";

type Reacted = { reaction: InsightReactionKind; at: number | null };

/**
 * Opened is when they first saw it; the reaction is whichever of kept, done and postponed they
 * did last, a tie read in that order; acted passes through.
 */
export function insightReactionOf({
  userId,
  seenAt,
  keptAt,
  archivedAt,
  postponedAt,
  postponedUntil,
  actedAt,
  actionKind,
  actionId,
}: InsightReaderState & { userId: string }): InsightReaction {
  const reacted: Reacted[] = [
    { reaction: "kept", at: keptAt },
    { reaction: "done", at: archivedAt },
    { reaction: "postponed", at: postponedAt },
  ];
  const [last] = reacted
    .flatMap(({ reaction, at }) => (at === null ? [] : [{ reaction, at }]))
    .toSorted((a, b) => b.at - a.at);
  return {
    userId,
    openedAt: seenAt,
    reaction: last?.reaction ?? null,
    reactedAt: last?.at ?? null,
    postponedUntil: last?.reaction === "postponed" ? postponedUntil : null,
    actedAt,
    actionKind,
    actionId,
  };
}
