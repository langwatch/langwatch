import { SignUpReviewRepository, type SignUpReviewRow } from "../sign-up-review.repository.ts";

/** In-memory `SignUpReviewRepository`, for tests and a memory-backed boot. */
export class MemorySignUpReviewRepository extends SignUpReviewRepository {
  readonly rows = new Map<string, SignUpReviewRow>();

  private constructor() {
    super();
  }

  static create(): MemorySignUpReviewRepository {
    return new MemorySignUpReviewRepository();
  }

  async find({ userId }: { userId: string }): Promise<SignUpReviewRow | null> {
    return this.rows.get(userId) ?? null;
  }

  async findForUsers({ userIds }: { userIds: readonly string[] }): Promise<SignUpReviewRow[]> {
    return userIds.flatMap((userId) => {
      const row = this.rows.get(userId);
      return row ? [row] : [];
    });
  }

  async recordIfAbsent({ row }: { row: SignUpReviewRow }): Promise<void> {
    if (!this.rows.has(row.userId)) this.rows.set(row.userId, row);
  }

  async holdForReview({
    userId,
    screeningId,
    decision,
  }: Pick<SignUpReviewRow, "userId" | "screeningId" | "decision">): Promise<boolean> {
    const row = this.rows.get(userId);
    if (!row || row.underReview || row.settledAt !== null) return false;
    this.rows.set(userId, { ...row, screeningId, decision, underReview: true });
    return true;
  }

  async settle({
    userId,
    at,
  }: {
    userId: string;
    at: SignUpReviewRow["createdAt"];
  }): Promise<boolean> {
    const row = this.rows.get(userId);
    if (!row || row.settledAt !== null) return false;
    this.rows.set(userId, { ...row, underReview: false, settledAt: at });
    return true;
  }

  async deleteForUser({ userId }: { userId: string }): Promise<void> {
    this.rows.delete(userId);
  }
}
