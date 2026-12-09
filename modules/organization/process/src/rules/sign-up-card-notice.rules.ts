/**
 * What a sign-up card shows (ADR-228): the template's props, the thread lines still to post, and
 * whether the card is shown or holds a refusal. The fold itself lives in sign-up-card.rules.ts.
 */
import type { SignUpCardNoticeProps } from "@langwatch/internal-slack";

import type { SignUpCardState } from "./sign-up-card-state.rules.ts";

/** The account the Ops button acts on: one, or none. */
function opsAccountsOf({ state }: { state: SignUpCardState }): string[] {
  const { verdict } = state;
  const opened = state.openedFor === undefined ? state.userId : state.openedFor;
  const owned = verdict?.screeningId === undefined ? state.userId : null;
  const account = verdict ? (verdict.userId ?? owned) : opened;
  return account === null ? [] : [account];
}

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
    // The verdict's own account, else the account of the event that opened a verdict-less card.
    // A screening's verdict no link named yet has none: on a shared inbox the card's first
    // account may be another person's (ADR-228 v4). A state folded before `openedFor` keeps its.
    userId: opsAccountsOf({ state })[0] ?? null,
    appUrl,
  };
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

type MessageRef = Readonly<{ channel: string; ts: string }>;

/** The erased post with `refs` added to the messages left to remove. */
export function withLeftovers({
  kept,
  refs,
}: {
  kept: ErasedPost | null;
  refs: readonly MessageRef[];
}): ErasedPost {
  return { search: kept?.search ?? null, leftovers: [...(kept?.leftovers ?? []), ...refs] };
}

/** What is still to remove once a run `handled` part: a search or a message added since stays. */
export function erasedPostsAfter({
  kept,
  handled,
}: {
  kept: ErasedPost | null;
  handled: ErasedPost;
}): ErasedPost[] {
  if (kept === null) return [];
  const done = new Set(handled.leftovers.map((ref) => `${ref.channel}/${ref.ts}`));
  const leftovers = kept.leftovers.filter((ref) => !done.has(`${ref.channel}/${ref.ts}`));
  const search =
    kept.search !== null &&
    handled.search !== null &&
    kept.search.messageKey === handled.search.messageKey &&
    kept.search.postingSince === handled.search.postingSince
      ? null
      : kept.search;
  return search === null && leftovers.length === 0 ? [] : [{ search, leftovers }];
}
