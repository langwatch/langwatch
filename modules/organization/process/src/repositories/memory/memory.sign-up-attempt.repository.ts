import { SignUpAttemptRepository, type SignUpAttemptRow } from "../sign-up-attempt.repository.ts";

/** In-memory `SignUpAttemptRepository`, for tests and a memory-backed boot. */
export class MemorySignUpAttemptRepository extends SignUpAttemptRepository {
  readonly rows: SignUpAttemptRow[] = [];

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

  async linkUser({ screeningId, userId }: { screeningId: string; userId: string }): Promise<void> {
    const index = this.rows.findIndex((row) => row.screeningId === screeningId);
    const row = this.rows[index];
    if (row) this.rows[index] = { ...row, userId };
  }

  async findLatestSince({
    email,
    since,
  }: {
    email: string;
    since: SignUpAttemptRow["createdAt"];
  }): Promise<SignUpAttemptRow | null> {
    const recent = this.rows.filter(
      (row) => row.email === email && row.createdAt.epochMilliseconds >= since.epochMilliseconds,
    );
    return (
      recent.toSorted((a, b) => b.createdAt.epochMilliseconds - a.createdAt.epochMilliseconds)[0] ??
      null
    );
  }
}
