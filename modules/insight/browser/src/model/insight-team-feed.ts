/**
 * The Team feed beside a person's own (ADR-006): which feed the page reads, why a card holds
 * the controls that would post to Langy, and how a card names the members who acted on it.
 * @see modules/insight/specs/insight-team-feed.feature
 */

import type { InsightAudience, InsightReactions } from "@langwatch/insight-contract";

/** The reader's own insights, or the project team's. */
export type InsightFeed = "mine" | "team";

/** An address naming no feed, or one this page does not know, opens the person's own. */
export function insightFeedOf(value: string | undefined): InsightFeed {
  return value === "team" ? "team" : "mine";
}

const NO_LANGY_ACCESS = "You need access to Langy to do this";
const READ_ONLY_ACCESS = "Read-only access";
const TEAM_TURN_UNAVAILABLE = "Available when Langy can work as the team";

/** Why a control is greyed, shown as its tooltip; undefined while it may be used. */
export type InsightCardHolds = {
  /** An action with a prompt, and Comment: both post to Langy. */
  send: string | undefined;
  /** An action with an empty prompt: it only marks the insight done for the presser. */
  dismiss: string | undefined;
};

/**
 * Every post on a team card is refused until Langy's team-actor turn lands (ADR-006 decision 13)
 * and no read tells the browser when it has, so a team card holds them always. Not on the team
 * is read as no `langy:create`: membership is not exposed to the browser either.
 */
export function insightCardHolds({
  audience,
  canTalkToLangy,
}: {
  audience: InsightAudience;
  canTalkToLangy: boolean;
}): InsightCardHolds {
  if (audience === "team") {
    return canTalkToLangy
      ? { send: TEAM_TURN_UNAVAILABLE, dismiss: undefined }
      : { send: READ_ONLY_ACCESS, dismiss: READ_ONLY_ACCESS };
  }
  const held = canTalkToLangy ? undefined : NO_LANGY_ACCESS;
  return { send: held, dismiss: held };
}

/** The members whose press or comment is on record; opening or keeping it is not acting. */
export function actedMemberCount(reactions: InsightReactions): number {
  return reactions.members.filter(({ actedAt }) => actedAt !== null).length;
}

/** The line a team card starts its controls with, e.g. "Acted on by 2 people". */
export function actedOnWords(count: number): string {
  return `Acted on by ${count} ${count === 1 ? "person" : "people"}`;
}
