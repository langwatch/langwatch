/**
 * What a sign-up card shows (ADR-228): the template's props, the thread lines still to post, and
 * whether the card is shown or holds a refusal. The fold itself lives in sign-up-card.rules.ts.
 */
import type { SignUpCardNoticeProps } from "@langwatch/internal-slack";

import type { SignUpCardState } from "./sign-up-card-state.rules.ts";

/** What the card template draws from the state. */
export function cardNoticeProps({
  state,
  appUrl,
}: {
  state: SignUpCardState;
  appUrl: string;
}): SignUpCardNoticeProps {
  const aliasTries = state.lines.filter((line) => line.words.startsWith("Same inbox: ")).length;
  return {
    verdict: state.verdict?.word ?? "allowed",
    email: state.email,
    doors: state.doors.length > 0 ? state.doors.map((one) => one.door) : ["email"],
    decidedBy: state.decidedBy,
    company: state.company
      ? { name: state.company.name, seriesCount: state.company.seriesCount }
      : null,
    aliasTries,
    userId: reviewedAccountOf({ state }),
    appUrl,
  };
}

/**
 * The account the review buttons act on: the verdict's own. A screening's verdict whose account no
 * link named yet has none (on a shared inbox it may be another's); any other falls back to the card's.
 */
function reviewedAccountOf({ state }: { state: SignUpCardState }): string | null {
  const { verdict } = state;
  if (verdict?.userId) return verdict.userId;
  return verdict?.screeningId === undefined ? state.userId : null;
}

/** The thread lines Slack does not have yet, in their own time order. */
export function linesToPost({
  state,
  posted,
}: {
  state: SignUpCardState;
  posted: readonly string[];
}): SignUpCardState["lines"] {
  const have = new Set(posted);
  return state.lines.filter((line) => !have.has(line.key)).toSorted((a, b) => a.at - b.at);
}

/** Whether the card is shown in the channel now. */
export const isShown = (state: SignUpCardState): boolean => state.announcement === "card";

/** What an erased card's lane may have left in Slack: a post to find, and messages not removed. */
export type ErasedPost = Readonly<{
  search: Readonly<{ messageKey: string; postingSince: number }> | null;
  leftovers: readonly Readonly<{ channel: string; ts: string }>[];
}>;

/** What erasure keeps of a card's last post attempt: one whose Slack id was never saved. */
export function erasedPostsOf({
  state,
  slackTs,
}: {
  state: SignUpCardState | null;
  slackTs: string | null;
}): ErasedPost[] {
  return slackTs === null && state?.messageKey !== undefined && state.postingSince !== undefined
    ? [
        {
          search: { messageKey: state.messageKey, postingSince: state.postingSince },
          leftovers: [],
        },
      ]
    : [];
}
