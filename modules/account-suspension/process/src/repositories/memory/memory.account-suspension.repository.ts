import type { Instant } from "@langwatch/time";

import type {
  AccountSuspensionRepository,
  AccountSuspensionRow,
  NewAccountSuspension,
} from "../account-suspension.repository.ts";

/** The memory twin: the same claims over a map, the open-per-person rule included. */
export class MemoryAccountSuspensionRepository implements AccountSuspensionRepository {
  readonly #rows = new Map<string, AccountSuspensionRow>();

  static create(): MemoryAccountSuspensionRepository {
    return new MemoryAccountSuspensionRepository();
  }

  async findOpen({ userId }: { userId: string }): Promise<AccountSuspensionRow[]> {
    return [...this.#rows.values()].filter((row) => row.userId === userId && !row.liftedAt);
  }

  async findUnlifted({ userId }: { userId: string }): Promise<AccountSuspensionRow[]> {
    return [...this.#rows.values()].filter(
      (row) => row.userId === userId && row.status !== "lifted",
    );
  }

  async findNewest({ userId }: { userId: string }): Promise<AccountSuspensionRow[]> {
    return this.#newestFirst()
      .filter((row) => row.userId === userId)
      .slice(0, 1);
  }

  async findForUser({ userId }: { userId: string }): Promise<AccountSuspensionRow[]> {
    return this.#newestFirst().filter((row) => row.userId === userId);
  }

  async findById({ id }: { id: string }): Promise<AccountSuspensionRow[]> {
    const row = this.#rows.get(id);
    return row ? [row] : [];
  }

  async findRecent({ limit }: { limit: number }): Promise<AccountSuspensionRow[]> {
    return this.#newestFirst().slice(0, limit);
  }

  /** Checks and inserts without yielding, so two racing calls never both open a row. */
  async createOpen(
    row: NewAccountSuspension,
    guard?: { newestId: string | null },
  ): Promise<boolean> {
    const unlifted = [...this.#rows.values()].some(
      (existing) => existing.userId === row.userId && existing.status !== "lifted",
    );
    if (unlifted) return false;
    if (guard !== undefined) {
      const newest = this.#newestFirst().find((existing) => existing.userId === row.userId);
      if ((newest?.id ?? null) !== guard.newestId) return false;
    }
    const last = this.#newestFirst().find((existing) => existing.userId === row.userId);
    const after = last?.suspendedAt.add({ milliseconds: 1 });
    this.#rows.set(row.id, {
      ...row,
      suspendedAt:
        after && after.epochMilliseconds > row.suspendedAt.epochMilliseconds
          ? after
          : row.suspendedAt,
      status: "suspending",
      failedSteps: [],
      retries: 0,
      lastRunAt: row.suspendedAt,
      needsHuman: [],
      disabledOrganizationIds: [],
      stoppedProjectIds: [],
      liftedAt: null,
      liftedByUserId: null,
      liftReason: null,
      liftAttemptId: null,
    });
    return true;
  }

  async recordPrior({
    id,
    disabledOrganizationIds = [],
    stoppedProjectIds = [],
  }: {
    id: string;
    disabledOrganizationIds?: readonly string[];
    stoppedProjectIds?: readonly string[];
  }): Promise<void> {
    const row = this.#rows.get(id);
    if (!row) return;
    this.#rows.set(id, {
      ...row,
      disabledOrganizationIds: union(row.disabledOrganizationIds, disabledOrganizationIds),
      stoppedProjectIds: union(row.stoppedProjectIds, stoppedProjectIds),
    });
  }

  async finishRun({
    id,
    status,
    counts,
    failedSteps,
    needsHuman,
    retries,
    at,
  }: Parameters<AccountSuspensionRepository["finishRun"]>[0]): Promise<boolean> {
    const row = this.#rows.get(id);
    if (!row || row.liftedAt) return false;
    this.#rows.set(id, { ...row, status, counts, failedSteps, needsHuman, retries, lastRunAt: at });
    return true;
  }

  async findStuck({
    endedBefore,
    limit,
  }: {
    endedBefore: Instant;
    limit: number;
  }): Promise<AccountSuspensionRow[]> {
    return this.#newestFirst()
      .toReversed()
      .filter((row) => isQuietSuspending({ row, endedBefore }))
      .slice(0, limit);
  }

  async claimRetry({
    id,
    endedBefore,
    at,
  }: {
    id: string;
    endedBefore: Instant;
    at: Instant;
  }): Promise<boolean> {
    const row = this.#rows.get(id);
    if (!row || !isQuietSuspending({ row, endedBefore })) return false;
    this.#rows.set(id, { ...row, lastRunAt: at });
    return true;
  }

  async claimLift({
    id,
    liftedByUserId,
    liftReason,
    at,
    attemptId,
  }: {
    id: string;
    liftedByUserId: string;
    liftReason: string;
    at: Instant;
    attemptId: string;
  }): Promise<boolean> {
    const row = this.#rows.get(id);
    if (!row || row.liftedAt) return false;
    this.#rows.set(id, {
      ...row,
      status: "lifting",
      liftedAt: at,
      liftedByUserId,
      liftReason,
      liftAttemptId: attemptId,
    });
    return true;
  }

  async beginLiftAttempt({ id, attemptId }: { id: string; attemptId: string }): Promise<boolean> {
    const row = this.#rows.get(id);
    if (row?.status !== "lifting") return false;
    this.#rows.set(id, { ...row, liftAttemptId: attemptId });
    return true;
  }

  async finishLift({ id, attemptId }: { id: string; attemptId: string }): Promise<void> {
    const row = this.#rows.get(id);
    if (row?.status === "lifting" && row.liftAttemptId === attemptId) {
      this.#rows.set(id, { ...row, status: "lifted" });
    }
  }

  async reopenLift({ id }: { id: string }): Promise<boolean> {
    const row = this.#rows.get(id);
    if (!row?.liftedAt) return false;
    const other = [...this.#rows.values()].some(
      (existing) =>
        existing.userId === row.userId && existing.id !== id && existing.status !== "lifted",
    );
    if (other) return false;
    this.#rows.set(id, { ...row, status: "lifting", liftAttemptId: null });
    return true;
  }

  async markFoundActive({ id }: { id: string }): Promise<void> {
    const row = this.#rows.get(id);
    if (row) this.#rows.set(id, { ...row, wasDeactivated: false });
  }

  #newestFirst(): AccountSuspensionRow[] {
    return [...this.#rows.values()].toSorted((a, b) => {
      const byTime = b.suspendedAt.epochMilliseconds - a.suspendedAt.epochMilliseconds;
      if (byTime !== 0) return byTime;
      if (a.id === b.id) return 0;
      return a.id < b.id ? 1 : -1;
    });
  }
}

function isQuietSuspending({
  row,
  endedBefore,
}: {
  row: AccountSuspensionRow;
  endedBefore: Instant;
}): boolean {
  const since = row.lastRunAt ?? row.suspendedAt;
  return (
    row.status === "suspending" &&
    row.liftedAt === null &&
    since.epochMilliseconds < endedBefore.epochMilliseconds
  );
}

function union(held: readonly string[], added: readonly string[]): string[] {
  return [...new Set([...held, ...added])];
}
