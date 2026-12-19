import type { SignUpCardEventRecordedData } from "@langwatch/organization-contract";
import { SignUpCardError } from "@langwatch/organization-contract/sign-up-card.errors";
import type { Instant } from "@langwatch/time";

import {
  type ErasedPost,
  erasedPostsAfter,
  erasedPostsOf,
  withLeftovers,
} from "../../rules/sign-up-card-notice.rules.ts";
import { scrubAccount } from "../../rules/sign-up-card-scrub.rules.ts";
import type { SignUpCardDetails, SignUpCardState } from "../../rules/sign-up-card-state.rules.ts";
import {
  addressMarkerOf,
  claimDetailsKeyOf,
  detailsAfter,
  erasedInboxOf,
  isRefusal,
} from "../../rules/sign-up-card.rules.ts";
import { SignUpCardRepository, type SignUpCardRow } from "../sign-up-card.repository.ts";
import {
  blankRow,
  leaveTombstones,
  refusesAccount,
  refusesAddress,
} from "./memory.sign-up-card-erasure.store.ts";
import { MemorySignUpCardUnsent } from "./memory.sign-up-card-unsent.store.ts";

/** `userIds` with `userId` linked once; none to link leaves them as they are. */
const linked = ({
  userIds,
  userId,
}: {
  userIds: readonly string[];
  userId: string | null;
}): string[] => (userId === null || userIds.includes(userId) ? [...userIds] : [...userIds, userId]);

/** In-memory `SignUpCardRepository`, for tests and a memory-backed boot. */
export class MemorySignUpCardRepository extends SignUpCardRepository {
  readonly rows = new Map<string, SignUpCardRow>();

  /** Protected: the card-lane tests' faulty store extends it. */
  protected constructor() {
    super();
  }

  static create(): MemorySignUpCardRepository {
    return new MemorySignUpCardRepository();
  }

  async claimCard({
    inbox,
    userId,
    email,
    newCardKey,
    at,
  }: {
    inbox: string;
    userId: string | null;
    email: string;
    newCardKey: string;
    at: Instant;
  }): Promise<string[]> {
    const rows = [...this.rows.values()];
    const tombs = [erasedInboxOf({ inbox }), erasedInboxOf({ inbox: addressMarkerOf({ email }) })];
    const tombstoned = rows.some((row) => tombs.includes(row.inbox));
    if (tombstoned) return [];
    if (userId !== null && refusesAccount({ rows: this.rows, userId })) return [];
    const row = rows.find((one) => one.inbox === inbox) ?? {
      ...blankRow({ cardKey: newCardKey, inbox, at }),
      email,
    };
    // The account's address with its link, in one write: erasing another account keeps the card.
    const claimKey = userId === null ? null : claimDetailsKeyOf({ userId });
    const details =
      claimKey === null || row.details[claimKey]
        ? row.details
        : { ...row.details, [claimKey]: { email, userId: userId! } };
    this.rows.set(row.cardKey, {
      ...row,
      details,
      userIds: linked({ userIds: row.userIds, userId }),
    });
    return [row.cardKey];
  }

  async keepDetails({
    cardKey,
    eventKey,
    details,
  }: {
    cardKey: string;
    eventKey: string;
    details: SignUpCardDetails;
  }): Promise<boolean> {
    const row = this.rows.get(cardKey);
    if (!row || row.erased) return false;
    const { rows } = this;
    if (details.userId !== undefined && refusesAccount({ rows, userId: details.userId })) {
      return false;
    }
    // An address erased off a card that lives on: an event naming it brings nothing back.
    if (refusesAddress({ rows, emails: [details.email, details.aliasEmail] })) return false;
    const next = detailsAfter({ kept: row.details[eventKey], details });
    if (!next.changed) return true;
    this.rows.set(cardKey, {
      ...row,
      details: { ...row.details, [eventKey]: next.details },
      userIds: linked({ userIds: row.userIds, userId: details.userId ?? null }),
    });
    return true;
  }

  readonly #unsent = new MemorySignUpCardUnsent();

  async keepUnsent({
    cardKey,
    eventKey,
    data,
  }: {
    cardKey: string;
    eventKey: string;
    data: SignUpCardEventRecordedData;
  }): Promise<void> {
    const row = this.rows.get(cardKey);
    if (!row || row.erased) return;
    this.#unsent.keep({ cardKey, eventKey, data });
  }

  async findUnsent({
    limit,
  }: {
    limit: number;
  }): Promise<{ cardKey: string; eventKey: string; data: SignUpCardEventRecordedData }[]> {
    return this.#unsent.find({
      limit,
      live: (cardKey) => this.rows.get(cardKey)?.erased === false,
    });
  }

  async keepLeftovers({
    cardKey,
    refs,
  }: {
    cardKey: string;
    refs: readonly { channel: string; ts: string }[];
  }): Promise<void> {
    const row = this.rows.get(cardKey);
    if (row?.erased) {
      this.rows.set(cardKey, { ...row, erasedPost: withLeftovers({ kept: row.erasedPost, refs }) });
    }
  }

  async clearErasedPost({
    cardKey,
    handled,
  }: {
    cardKey: string;
    handled: ErasedPost;
  }): Promise<void> {
    const row = this.rows.get(cardKey);
    if (!row) return;
    const [left] = erasedPostsAfter({ kept: row.erasedPost, handled });
    this.rows.set(cardKey, { ...row, erasedPost: left ?? null });
  }

  async clearUnsent({ cardKey, eventKey }: { cardKey: string; eventKey: string }): Promise<void> {
    this.#unsent.clear({ cardKey, eventKey });
  }

  async findCard({ cardKey }: { cardKey: string }): Promise<SignUpCardRow[]> {
    const row = this.rows.get(cardKey);
    return row ? [row] : [];
  }

  async save(input: {
    cardKey: string;
    state: SignUpCardState;
    postedLineKeys: readonly string[];
    pendingLineKey: string | null;
    slackChannel: string | null;
    slackTs: string | null;
    scrubs: number;
  }): Promise<boolean> {
    const row = this.rows.get(input.cardKey);
    if (!row || row.erased) return false;
    if (row.scrubs !== input.scrubs) {
      throw SignUpCardError.scrubbedSinceRead({ cardKey: input.cardKey });
    }
    // A copy, as a database would keep it: the caller's arrays may change after the save.
    const {
      cardKey: _,
      scrubs: __,
      ...saved
    } = {
      ...input,
      postedLineKeys: [...input.postedLineKeys],
    };
    this.rows.set(input.cardKey, { ...row, ...saved });
    return true;
  }

  async clearScrubbed({
    cardKey,
    lineKeys,
  }: {
    cardKey: string;
    lineKeys: readonly string[];
  }): Promise<void> {
    const row = this.rows.get(cardKey);
    if (!row || row.erased) return;
    this.rows.set(cardKey, {
      ...row,
      postedLineKeys: row.postedLineKeys.filter((key) => !lineKeys.includes(key)),
      scrubbedLineKeys: row.scrubbedLineKeys.filter((key) => !lineKeys.includes(key)),
    });
  }

  async countRefusalsShownSince({ since }: { since: Instant }): Promise<number> {
    return [...this.rows.values()].filter(
      (row) =>
        row.state !== null &&
        row.state.announcement !== null &&
        isRefusal(row.state) &&
        (row.state.announcedAt ?? 0) >= since.epochMilliseconds,
    ).length;
  }

  async findHeld({ limit }: { limit: number }): Promise<SignUpCardRow[]> {
    return [...this.rows.values()]
      .filter((row) => row.state?.announcement === "held" && isRefusal(row.state))
      .toSorted((a, b) => a.createdAt.epochMilliseconds - b.createdAt.epochMilliseconds)
      .slice(0, limit);
  }

  async eraseForPerson({
    userId,
    inboxes,
    emails,
    newCardKeys,
    scrubbedEventOf,
    at,
  }: {
    userId: string | null;
    inboxes: readonly string[];
    emails: readonly string[];
    newCardKeys: () => string;
    scrubbedEventOf: (input: { cardKey: string }) => SignUpCardEventRecordedData;
    at: Instant;
  }): Promise<{ erased: number; scrubbedCardKeys: string[] }> {
    let erased = 0;
    const scrubbedCardKeys: string[] = [];
    const seen = new Set<string>();
    const addresses: string[] = [];
    for (const [key, row] of this.rows) {
      if (row.erased) continue;
      const isLinked = userId !== null && row.userIds.includes(userId);
      if (!isLinked && !inboxes.includes(row.inbox)) continue;
      seen.add(row.inbox);
      const outcome = scrubAccount({ card: row, userId, emails });
      if (outcome.kind === "scrub") {
        const { kind: _, erasedAddresses, ...scrubbed } = outcome;
        addresses.push(...erasedAddresses);
        this.rows.set(key, { ...row, ...scrubbed, scrubs: row.scrubs + 1 });
        const cleanup = scrubbedEventOf({ cardKey: key });
        this.#unsent.keep({ cardKey: key, eventKey: cleanup.eventKey, data: cleanup });
        scrubbedCardKeys.push(key);
        continue;
      }
      this.#unsent.drop({ cardKey: key });
      this.rows.set(key, {
        ...blankRow({ cardKey: key, inbox: erasedInboxOf({ inbox: row.inbox }), at }),
        // Only the erased account: the others on a shared card stay free to sign up.
        userIds: userId === null ? [] : [userId],
        erased: true,
        erasedPost: erasedPostsOf(row)[0] ?? null,
      });
      erased++;
    }
    leaveTombstones({
      rows: this.rows,
      userId,
      inboxes: inboxes.filter((one) => !seen.has(one)),
      addresses,
      newCardKeys,
      at,
    });
    return { erased, scrubbedCardKeys };
  }

  async deleteCreatedBefore({ before }: { before: Instant }): Promise<number> {
    let deleted = 0;
    for (const [key, row] of this.rows) {
      if (row.createdAt.epochMilliseconds < before.epochMilliseconds) {
        this.rows.delete(key);
        this.#unsent.drop({ cardKey: key });
        deleted++;
      }
    }
    return deleted;
  }
}
