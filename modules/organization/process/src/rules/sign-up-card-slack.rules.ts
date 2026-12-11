/**
 * Where a sign-up card meets Slack (ADR-228): the window a crashed write is looked for in, the
 * key a thread line has there, the lines a scrub takes out, and the notice as Slack draws it.
 */
import { signUpCardNotice, type SlackNoticeMessage } from "@langwatch/internal-slack";
import { type Instant, Temporal } from "@langwatch/time";

import type { SignUpCardRow } from "../repositories/sign-up-card.repository.ts";
import { cardNoticeProps, isShown, linesToPost } from "./sign-up-card-notice.rules.ts";
import type { SignUpCardState } from "./sign-up-card-state.rules.ts";
import { hashedKey } from "./sign-up-card.rules.ts";

/** Slack's clock and ours may differ a little: the look-back starts this much earlier. */
const LOOK_BACK_MARGIN_MINUTES = 5;

type MessageRef = Readonly<{ channel: string; ts: string }>;
type LineBook = Pick<SignUpCardRow, "postedLineKeys" | "pendingLineKey" | "scrubbedLineKeys">;

/** Where a crashed write is looked for: around its attempt's saved time, or up to it if unsaved. */
export function lookBackWindow({ at }: { at: number | undefined }): {
  since: Instant;
  until: Instant;
} {
  const margin = { minutes: LOOK_BACK_MARGIN_MINUTES };
  const saved = Temporal.Instant.fromEpochMilliseconds(at ?? 0);
  return { since: at === undefined ? saved : saved.subtract(margin), until: saved.add(margin) };
}

/** A thread line's key in Slack: hashed with the card's own random key, never the card key. */
export function slackLineKey({
  messageKey,
  lineKey,
}: {
  messageKey: string;
  lineKey: string;
}): string {
  return hashedKey(messageKey, lineKey);
}

/** The thread lines to take out of Slack: the scrubbed ones, and any the state no longer holds. */
export function staleLineKeys({ row, state }: { row: LineBook; state: SignUpCardState }): string[] {
  const held = new Set(state.lines.map((line) => line.key));
  const written = [...row.postedLineKeys, ...(row.pendingLineKey ? [row.pendingLineKey] : [])];
  return [...new Set([...row.scrubbedLineKeys, ...written.filter((key) => !held.has(key))])];
}

/** The card's line book once `lineKeys` left Slack. */
export function withoutLines<Row extends LineBook>({
  row,
  lineKeys,
}: {
  row: Row;
  lineKeys: readonly string[];
}): Row {
  const pending = row.pendingLineKey;
  return {
    ...row,
    postedLineKeys: row.postedLineKeys.filter((key) => !lineKeys.includes(key)),
    pendingLineKey: pending !== null && lineKeys.includes(pending) ? null : pending,
    scrubbedLineKeys: [],
  };
}

/** The card with no message in Slack: a deleted one is posted afresh with its whole thread. */
export function withoutMessage<
  Row extends LineBook & Pick<SignUpCardRow, "slackChannel" | "slackTs">,
>({ row }: { row: Row }): Row {
  return { ...row, slackChannel: null, slackTs: null, postedLineKeys: [], pendingLineKey: null };
}

/** Whether Slack already has the card whole: nothing pending, scrubbed or still to post. */
export function isSettled({
  row,
  state,
  edits,
}: {
  row: LineBook & Pick<SignUpCardRow, "slackTs">;
  state: SignUpCardState;
  edits: boolean;
}): boolean {
  return (
    row.pendingLineKey === null &&
    row.scrubbedLineKeys.length === 0 &&
    linesToPost({ state, posted: row.postedLineKeys }).length === 0 &&
    (row.slackTs !== null || !isShown(state) || !edits)
  );
}

const refKey = (ref: MessageRef): string => `${ref.channel}/${ref.ts}`;

/** Each message once, by channel and time stamp, in first-seen order. */
export function uniqueRefs({ refs }: { refs: readonly MessageRef[] }): MessageRef[] {
  const byKey = new Map<string, MessageRef>();
  for (const ref of refs) if (!byKey.has(refKey(ref))) byKey.set(refKey(ref), ref);
  return [...byKey.values()];
}

/** Of an erased card's messages a run tried: found ones it could not remove, leftovers it did. */
export function removalOutcome({
  leftovers,
  failed,
}: {
  leftovers: readonly MessageRef[];
  failed: readonly MessageRef[];
}): { lost: MessageRef[]; removed: MessageRef[] } {
  const left = new Set(leftovers.map(refKey));
  const stuck = new Set(failed.map(refKey));
  return {
    lost: failed.filter((ref) => !left.has(refKey(ref))),
    removed: leftovers.filter((ref) => !stuck.has(refKey(ref))),
  };
}

/** Where and when a notice was drawn, for its footer. */
export function noticeOrigin({ appUrl, at }: { appUrl: string; at: Instant }): {
  environment: string;
  sentAt: number;
} {
  return { environment: new URL(appUrl).host, sentAt: at.epochMilliseconds };
}

/** The card notice as Slack draws it. */
export function cardNotice({
  state,
  appUrl,
  at,
}: {
  state: SignUpCardState;
  appUrl: string;
  at: Instant;
}): SlackNoticeMessage {
  return signUpCardNotice.render({
    props: cardNoticeProps({ state, appUrl }),
    origin: noticeOrigin({ appUrl, at }),
  });
}
