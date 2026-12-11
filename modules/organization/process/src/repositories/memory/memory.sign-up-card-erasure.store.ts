/**
 * The in-memory sign-up card tombstones (ADR-228 v4): a blank row, whether a tombstone refuses an
 * account or an address, and the tombstones and markers an erasure leaves.
 */
import type { Instant } from "@langwatch/time";

import { addressMarkerOf, erasedInboxOf } from "../../rules/sign-up-card.rules.ts";
import type { SignUpCardRow } from "../sign-up-card.repository.ts";

/** A row with nothing on it yet. */
export const blankRow = ({
  cardKey,
  inbox,
  at,
}: {
  cardKey: string;
  inbox: string;
  at: Instant;
}): SignUpCardRow => ({
  cardKey,
  inbox,
  email: "",
  details: {},
  state: null,
  postedLineKeys: [],
  pendingLineKey: null,
  slackChannel: null,
  slackTs: null,
  userIds: [],
  scrubbedLineKeys: [],
  scrubs: 0,
  erased: false,
  erasedPost: null,
  createdAt: at,
});

/** Whether a tombstone refuses this account. */
export function refusesAccount({
  rows,
  userId,
}: {
  rows: ReadonlyMap<string, SignUpCardRow>;
  userId: string;
}): boolean {
  return [...rows.values()].some((row) => row.erased && row.userIds.includes(userId));
}

/** Whether a marker refuses one of these addresses. */
export function refusesAddress({
  rows,
  emails,
}: {
  rows: ReadonlyMap<string, SignUpCardRow>;
  emails: readonly (string | undefined)[];
}): boolean {
  const markers = new Set(
    emails.flatMap((email) =>
      email === undefined ? [] : [erasedInboxOf({ inbox: addressMarkerOf({ email }) })],
    ),
  );
  return [...rows.values()].some((row) => markers.has(row.inbox));
}

/** A tombstone per inbox with no card and per erased address, and a marker for a free account. */
export function leaveTombstones({
  rows,
  userId,
  inboxes,
  addresses,
  newCardKeys,
  at,
}: {
  rows: Map<string, SignUpCardRow>;
  userId: string | null;
  inboxes: readonly string[];
  addresses: readonly string[];
  newCardKeys: () => string;
  at: Instant;
}): void {
  const free = userId !== null && !refusesAccount({ rows, userId });
  const markers = [
    ...addresses.map((email) => addressMarkerOf({ email })),
    ...(free ? [`account:${userId}`] : []),
  ];
  for (const inbox of [...inboxes, ...markers]) {
    const tomb = erasedInboxOf({ inbox });
    if ([...rows.values()].some((row) => row.inbox === tomb)) continue;
    const cardKey = newCardKeys();
    rows.set(cardKey, {
      ...blankRow({ cardKey, inbox: tomb, at }),
      userIds: userId === null ? [] : [userId],
      erased: true,
    });
  }
}
