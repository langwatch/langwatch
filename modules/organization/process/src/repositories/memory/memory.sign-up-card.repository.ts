import type { Instant } from "@langwatch/time";

import {
  isRefusal,
  type SignUpCardDetails,
  type SignUpCardState,
} from "../../rules/sign-up-card.rules.ts";
import { SignUpCardRepository, type SignUpCardRow } from "../sign-up-card.repository.ts";

/** In-memory `SignUpCardRepository`, for tests and a memory-backed boot. */
export class MemorySignUpCardRepository extends SignUpCardRepository {
  readonly rows = new Map<string, SignUpCardRow>();
  /** A test sets it to make the next `save` throw once, as a crash after Slack's OK would. */
  failNextSave = false;
  /** A test sets it to make the save this many saves from now throw once. */
  failSaveIn: number | null = null;

  private constructor() {
    super();
  }

  static create(): MemorySignUpCardRepository {
    return new MemorySignUpCardRepository();
  }

  async claimCard({
    inbox,
    email,
    newCardKey,
    at,
  }: {
    inbox: string;
    email: string;
    newCardKey: string;
    at: Instant;
  }): Promise<string> {
    const kept = [...this.rows.values()].find((row) => row.inbox === inbox);
    if (kept) return kept.cardKey;
    this.rows.set(newCardKey, {
      cardKey: newCardKey,
      inbox,
      email,
      details: {},
      state: null,
      postedLineKeys: [],
      pendingLineKey: null,
      slackChannel: null,
      slackTs: null,
      createdAt: at,
    });
    return newCardKey;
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
    if (!row || row.details[eventKey]) return;
    this.rows.set(cardKey, { ...row, details: { ...row.details, [eventKey]: details } });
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
  }): Promise<void> {
    if (this.failSaveIn !== null && --this.failSaveIn === 0) {
      this.failSaveIn = null;
      this.failNextSave = true;
    }
    if (this.failNextSave) {
      this.failNextSave = false;
      throw new Error("save failed");
    }
    const row = this.rows.get(input.cardKey);
    if (!row) return;
    const { cardKey: _, ...saved } = input;
    this.rows.set(input.cardKey, { ...row, ...saved });
  }

  async countRefusalsShownSince({ since }: { since: Instant }): Promise<number> {
    return [...this.rows.values()].filter(
      (row) =>
        row.state !== null &&
        row.state.announcement !== null &&
        isRefusal(row.state) &&
        row.createdAt.epochMilliseconds >= since.epochMilliseconds,
    ).length;
  }

  async findHeld({ limit }: { limit: number }): Promise<SignUpCardRow[]> {
    return [...this.rows.values()]
      .filter((row) => row.state?.announcement === "held")
      .toSorted((a, b) => a.createdAt.epochMilliseconds - b.createdAt.epochMilliseconds)
      .slice(0, limit);
  }

  async deleteForPerson({
    userId,
    inbox,
  }: {
    userId: string | null;
    inbox: string | null;
  }): Promise<number> {
    let deleted = 0;
    for (const [key, row] of this.rows) {
      const linked = userId !== null && row.state?.userId === userId;
      if (linked || (inbox !== null && row.inbox === inbox)) {
        this.rows.delete(key);
        deleted++;
      }
    }
    return deleted;
  }

  async deleteCreatedBefore({ before }: { before: Instant }): Promise<number> {
    let deleted = 0;
    for (const [key, row] of this.rows) {
      if (row.createdAt.epochMilliseconds < before.epochMilliseconds) {
        this.rows.delete(key);
        deleted++;
      }
    }
    return deleted;
  }
}
