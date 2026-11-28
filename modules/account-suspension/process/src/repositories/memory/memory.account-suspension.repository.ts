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

  async findNewest({ userId }: { userId: string }): Promise<AccountSuspensionRow[]> {
    return this.#newestFirst()
      .filter((row) => row.userId === userId)
      .slice(0, 1);
  }

  async findById({ id }: { id: string }): Promise<AccountSuspensionRow[]> {
    const row = this.#rows.get(id);
    return row ? [row] : [];
  }

  async findRecent({ limit }: { limit: number }): Promise<AccountSuspensionRow[]> {
    return this.#newestFirst().slice(0, limit);
  }

  async createOpen(row: NewAccountSuspension): Promise<boolean> {
    if ((await this.findOpen({ userId: row.userId })).length > 0) return false;
    this.#rows.set(row.id, {
      ...row,
      status: "suspending",
      failedSteps: [],
      needsHuman: [],
      disabledOrganizationIds: [],
      stoppedProjectIds: [],
      liftedAt: null,
      liftedByUserId: null,
      liftReason: null,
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
    counts,
    failedSteps,
    needsHuman,
  }: Parameters<AccountSuspensionRepository["finishRun"]>[0]): Promise<boolean> {
    const row = this.#rows.get(id);
    if (!row || row.liftedAt) return false;
    this.#rows.set(id, {
      ...row,
      counts,
      failedSteps,
      needsHuman,
      status: failedSteps.length === 0 ? "active" : "suspending",
    });
    return true;
  }

  async claimLift({
    id,
    liftedByUserId,
    liftReason,
    at,
  }: {
    id: string;
    liftedByUserId: string;
    liftReason: string;
    at: Instant;
  }): Promise<boolean> {
    const row = this.#rows.get(id);
    if (!row || row.liftedAt) return false;
    this.#rows.set(id, { ...row, status: "lifted", liftedAt: at, liftedByUserId, liftReason });
    return true;
  }

  #newestFirst(): AccountSuspensionRow[] {
    return [...this.#rows.values()].toSorted(
      (a, b) => b.suspendedAt.epochMilliseconds - a.suspendedAt.epochMilliseconds,
    );
  }
}

function union(held: readonly string[], added: readonly string[]): string[] {
  return [...new Set([...held, ...added])];
}
