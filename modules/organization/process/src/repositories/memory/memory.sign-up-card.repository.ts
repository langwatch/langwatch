import type { SignUpCardEventRecordedData } from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

import { erasedPostsOf } from "../../rules/sign-up-card-notice.rules.ts";
import {
  erasedInboxOf,
  isRefusal,
  type SignUpCardDetails,
  type SignUpCardState,
} from "../../rules/sign-up-card.rules.ts";
import { SignUpCardRepository, type SignUpCardRow } from "../sign-up-card.repository.ts";

const blankRow = ({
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
  userId: null,
  erased: false,
  erasedPost: null,
  createdAt: at,
});

/** In-memory `SignUpCardRepository`, for tests and a memory-backed boot. */
export class MemorySignUpCardRepository extends SignUpCardRepository {
  readonly rows = new Map<string, SignUpCardRow>();
  /** A test sets it to make the next `save` throw once, as a crash after Slack's OK would. */
  failNextSave = false;
  /** A test sets it to make the save this many saves from now throw once. */
  failSaveIn: number | null = null;
  /** A test sets it to make each card read answer late, so two syncs at once would race. */
  readDelayMs = 0;
  /** Set, it runs once right after the next card read: a test's erasure while a lane runs. */
  afterNextRead: (() => Promise<void>) | null = null;

  private constructor() {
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
    const tomb = erasedInboxOf({ inbox });
    if (
      rows.some(
        (row) => row.inbox === tomb || (row.erased && userId !== null && row.userId === userId),
      )
    ) {
      return [];
    }
    const kept = rows.find((row) => row.inbox === inbox);
    if (kept) {
      if (userId !== null && kept.userId === null) this.rows.set(kept.cardKey, { ...kept, userId });
      return [kept.cardKey];
    }
    this.rows.set(newCardKey, { ...blankRow({ cardKey: newCardKey, inbox, at }), email, userId });
    return [newCardKey];
  }

  async keepDetails({
    cardKey,
    eventKey,
    details,
  }: {
    cardKey: string;
    eventKey: string;
    details: SignUpCardDetails;
  }): Promise<void> {
    const row = this.rows.get(cardKey);
    if (!row || row.erased || row.details[eventKey]) return;
    this.rows.set(cardKey, {
      ...row,
      details: { ...row.details, [eventKey]: details },
      userId: row.userId ?? details.userId ?? null,
    });
  }

  /** Unsent events by card, then by event key; a twin of the row's `unsent` column. */
  readonly unsent = new Map<string, Map<string, SignUpCardEventRecordedData>>();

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
    const kept = this.unsent.get(cardKey) ?? new Map<string, SignUpCardEventRecordedData>();
    kept.set(eventKey, data);
    this.unsent.set(cardKey, kept);
  }

  async findUnsent({
    limit,
  }: {
    limit: number;
  }): Promise<{ cardKey: string; eventKey: string; data: SignUpCardEventRecordedData }[]> {
    return [...this.unsent.entries()]
      .filter(([cardKey]) => this.rows.get(cardKey)?.erased === false)
      .slice(0, limit)
      .flatMap(([cardKey, kept]) =>
        [...kept.entries()].map(([eventKey, data]) => ({ cardKey, eventKey, data })),
      );
  }

  async keepLeftovers({
    cardKey,
    refs,
  }: {
    cardKey: string;
    refs: readonly { channel: string; ts: string }[];
  }): Promise<void> {
    const row = this.rows.get(cardKey);
    if (!row?.erased) return;
    const kept = row.erasedPost;
    this.rows.set(cardKey, {
      ...row,
      erasedPost: {
        search: kept?.search ?? null,
        leftovers: [...(kept?.leftovers ?? []), ...refs],
      },
    });
  }

  async clearErasedPost({ cardKey }: { cardKey: string }): Promise<void> {
    const row = this.rows.get(cardKey);
    if (row) this.rows.set(cardKey, { ...row, erasedPost: null });
  }

  async clearUnsent({ cardKey, eventKey }: { cardKey: string; eventKey: string }): Promise<void> {
    const kept = this.unsent.get(cardKey);
    kept?.delete(eventKey);
    if (kept?.size === 0) this.unsent.delete(cardKey);
  }

  async findCard({ cardKey }: { cardKey: string }): Promise<SignUpCardRow[]> {
    const row = this.rows.get(cardKey);
    if (this.readDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.readDelayMs));
    const after = this.afterNextRead;
    this.afterNextRead = null;
    await after?.();
    return row ? [row] : [];
  }

  async save(input: {
    cardKey: string;
    state: SignUpCardState;
    postedLineKeys: readonly string[];
    pendingLineKey: string | null;
    slackChannel: string | null;
    slackTs: string | null;
  }): Promise<boolean> {
    if (this.failSaveIn !== null && --this.failSaveIn === 0) {
      this.failSaveIn = null;
      this.failNextSave = true;
    }
    if (this.failNextSave) {
      this.failNextSave = false;
      throw new Error("save failed");
    }
    const row = this.rows.get(input.cardKey);
    if (!row || row.erased) return false;
    // A copy, as a database would keep it: the caller's arrays may change after the save.
    const { cardKey: _, ...saved } = { ...input, postedLineKeys: [...input.postedLineKeys] };
    // A state that has not seen the account yet never clears the link `keepDetails` wrote.
    this.rows.set(input.cardKey, { ...row, ...saved, userId: input.state.userId ?? row.userId });
    return true;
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
    newCardKeys,
    at,
  }: {
    userId: string | null;
    inboxes: readonly string[];
    newCardKeys: () => string;
    at: Instant;
  }): Promise<number> {
    let erased = 0;
    const seen = new Set<string>();
    for (const [key, row] of this.rows) {
      if (row.erased) continue;
      const linked = userId !== null && row.userId === userId;
      if (!linked && !inboxes.includes(row.inbox)) continue;
      seen.add(row.inbox);
      this.unsent.delete(key);
      this.rows.set(key, {
        ...blankRow({ cardKey: key, inbox: erasedInboxOf({ inbox: row.inbox }), at }),
        userId: row.userId,
        erased: true,
        erasedPost: erasedPostsOf(row)[0] ?? null,
      });
      erased++;
    }
    // An account with no card yet still gets a marker, so a later claim for it is refused.
    const linked = [...this.rows.values()].some((row) => row.erased && row.userId === userId);
    const markers = userId !== null && !linked ? [`account:${userId}`] : [];
    for (const inbox of [...inboxes.filter((one) => !seen.has(one)), ...markers]) {
      const tomb = erasedInboxOf({ inbox });
      if ([...this.rows.values()].some((row) => row.inbox === tomb)) continue;
      const cardKey = newCardKeys();
      this.rows.set(cardKey, { ...blankRow({ cardKey, inbox: tomb, at }), userId, erased: true });
    }
    return erased;
  }

  async deleteCreatedBefore({ before }: { before: Instant }): Promise<number> {
    let deleted = 0;
    for (const [key, row] of this.rows) {
      if (row.createdAt.epochMilliseconds < before.epochMilliseconds) {
        this.rows.delete(key);
        this.unsent.delete(key);
        deleted++;
      }
    }
    return deleted;
  }
}
