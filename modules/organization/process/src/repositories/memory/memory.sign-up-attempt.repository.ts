import type { SignUpScreeningDecision } from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

import {
  type SignUpAttemptAnnouncement,
  SignUpAttemptRepository,
  type SignUpAttemptReview,
  type SignUpAttemptRow,
  type SignUpAttemptState,
} from "../sign-up-attempt.repository.ts";

/** In-memory `SignUpAttemptRepository`, for tests and a memory-backed boot. */
export class MemorySignUpAttemptRepository extends SignUpAttemptRepository {
  readonly rows: SignUpAttemptRow[] = [];
  readonly announcements = new Map<string, SignUpAttemptAnnouncement>();
  readonly reviews = new Map<string, SignUpAttemptReview>();

  private constructor() {
    super();
  }

  static create(): MemorySignUpAttemptRepository {
    return new MemorySignUpAttemptRepository();
  }

  async create({ row }: { row: SignUpAttemptRow }): Promise<void> {
    if (this.rows.some((stored) => stored.screeningId === row.screeningId)) {
      throw new Error(`sign-up attempt ${row.screeningId} is stored already`);
    }
    this.rows.push(row);
  }

  async findById({ screeningId }: { screeningId: string }): Promise<SignUpAttemptRow | null> {
    return this.rows.find((row) => row.screeningId === screeningId) ?? null;
  }

  async linkUser({ screeningId, userId }: { screeningId: string; userId: string }): Promise<void> {
    const index = this.rows.findIndex((row) => row.screeningId === screeningId);
    const row = this.rows[index];
    if (row) this.rows[index] = { ...row, userId };
  }

  async delete({ screeningId }: { screeningId: string }): Promise<void> {
    this.#deleteWhere((row) => row.screeningId === screeningId);
  }

  async deleteCreatedBefore({
    before,
  }: {
    before: SignUpAttemptRow["createdAt"];
  }): Promise<number> {
    return this.#deleteWhere((row) => row.createdAt.epochMilliseconds < before.epochMilliseconds);
  }

  async deleteForUser({ userId }: { userId: string }): Promise<number> {
    const emails = new Set(
      this.rows.filter((row) => row.userId === userId).map((row) => row.email),
    );
    return this.#deleteWhere((row) => row.userId === userId || emails.has(row.email));
  }

  async deleteForEmail({ email }: { email: string }): Promise<number> {
    return this.#deleteWhere((row) => row.email === email);
  }

  /** Like the Postgres row, an attempt's announcement and review go with it. */
  #deleteWhere(matches: (row: SignUpAttemptRow) => boolean): number {
    const before = this.rows.length;
    const kept = this.rows.filter((row) => !matches(row));
    for (const row of this.rows) {
      if (!matches(row)) continue;
      this.announcements.delete(row.screeningId);
      this.reviews.delete(row.screeningId);
    }
    this.rows.splice(0, this.rows.length, ...kept);
    return before - kept.length;
  }

  async findLatestSince({
    email,
    since,
  }: {
    email: string;
    since: SignUpAttemptRow["createdAt"];
  }): Promise<SignUpAttemptRow | null> {
    const recent = this.rows.filter(
      (row) =>
        row.email === email &&
        row.door !== "company" &&
        row.createdAt.epochMilliseconds >= since.epochMilliseconds,
    );
    return (
      recent.toSorted((a, b) => b.createdAt.epochMilliseconds - a.createdAt.epochMilliseconds)[0] ??
      null
    );
  }

  async findState({ screeningId }: { screeningId: string }): Promise<SignUpAttemptState | null> {
    const row = this.rows.find((stored) => stored.screeningId === screeningId);
    return row ? this.#stateOf(row) : null;
  }

  async recordAnnouncement({
    screeningIds,
    announcement,
  }: {
    screeningIds: readonly string[];
    announcement: SignUpAttemptAnnouncement;
  }): Promise<void> {
    for (const screeningId of screeningIds) {
      if (this.rows.some((row) => row.screeningId === screeningId)) {
        this.announcements.set(screeningId, announcement);
      }
    }
  }

  async countDecidedBetween({
    decision,
    from,
    to,
  }: {
    decision: SignUpScreeningDecision;
    from: Instant;
    to: Instant;
  }): Promise<number> {
    return this.rows.filter(
      (row) =>
        row.decision === decision &&
        row.createdAt.epochMilliseconds >= from.epochMilliseconds &&
        row.createdAt.epochMilliseconds <= to.epochMilliseconds,
    ).length;
  }

  async findHeld({ limit }: { limit: number }): Promise<SignUpAttemptRow[]> {
    return this.rows
      .filter((row) => this.announcements.get(row.screeningId) === "held")
      .toSorted((a, b) => a.createdAt.epochMilliseconds - b.createdAt.epochMilliseconds)
      .slice(0, limit);
  }

  async findLatestForUsers({
    userIds,
  }: {
    userIds: readonly string[];
  }): Promise<SignUpAttemptState[]> {
    return userIds.flatMap((userId) => {
      const latest = this.rows
        .filter((row) => row.userId === userId)
        .toSorted((a, b) => b.createdAt.epochMilliseconds - a.createdAt.epochMilliseconds)[0];
      return latest ? [this.#stateOf(latest)] : [];
    });
  }

  async findOpenReviewsForUser({ userId }: { userId: string }): Promise<SignUpAttemptRow[]> {
    return this.rows
      .filter(
        (row) =>
          row.userId === userId && row.decision !== "allow" && !this.reviews.has(row.screeningId),
      )
      .toSorted((a, b) => a.createdAt.epochMilliseconds - b.createdAt.epochMilliseconds);
  }

  async settleReview({
    screeningId,
    review,
  }: {
    screeningId: string;
    review: SignUpAttemptReview;
  }): Promise<void> {
    const index = this.rows.findIndex((row) => row.screeningId === screeningId);
    const row = this.rows[index];
    if (!row) return;
    this.rows[index] = { ...row, underReview: false };
    this.reviews.set(screeningId, review);
  }

  #stateOf(row: SignUpAttemptRow): SignUpAttemptState {
    return {
      row,
      announcement: this.announcements.get(row.screeningId) ?? null,
      review: this.reviews.get(row.screeningId) ?? null,
    };
  }

  async findCompanyScreeningsSince({
    userId,
    foldedName,
    since,
    limit,
  }: {
    userId: string;
    foldedName: string;
    since: SignUpAttemptRow["createdAt"];
    limit: number;
  }): Promise<SignUpAttemptRow[]> {
    return this.rows
      .filter(
        (row) =>
          row.userId === userId &&
          row.door === "company" &&
          row.companyFoldedName === foldedName &&
          row.createdAt.epochMilliseconds >= since.epochMilliseconds,
      )
      .toSorted((a, b) => b.createdAt.epochMilliseconds - a.createdAt.epochMilliseconds)
      .slice(0, limit);
  }

  async findCompanySeriesNames({
    seriesKey,
    since,
    before,
    excludingUserId,
    excludingName,
    limit,
  }: {
    seriesKey: string;
    since: SignUpAttemptRow["createdAt"];
    before: SignUpAttemptRow["createdAt"];
    excludingUserId: string | null;
    excludingName: string | null;
    limit: number;
  }): Promise<string[]> {
    return this.rows
      .filter(
        (row) =>
          row.companySeriesKey === seriesKey &&
          (excludingUserId === null || row.userId !== excludingUserId) &&
          (excludingName === null || row.companyFoldedName !== excludingName) &&
          row.createdAt.epochMilliseconds >= since.epochMilliseconds &&
          row.createdAt.epochMilliseconds < before.epochMilliseconds,
      )
      .toSorted((a, b) => b.createdAt.epochMilliseconds - a.createdAt.epochMilliseconds)
      .slice(0, limit)
      .flatMap((row) => (row.companyName ? [row.companyName] : []));
  }
}
