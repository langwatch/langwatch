import type { RetentionRewriteLeaseRepository } from "../retention-rewrite-lease.repository.ts";

/** The lease inside one process: it runs out as Redis's would. */
export class MemoryRetentionRewriteLeaseRepository implements RetentionRewriteLeaseRepository {
  static create({
    now = Date.now,
  }: { now?: () => number } = {}): MemoryRetentionRewriteLeaseRepository {
    return new MemoryRetentionRewriteLeaseRepository(now);
  }

  #held: { holder: string; expiresAt: number } | undefined;

  private constructor(private readonly now: () => number) {}

  async acquire({ holder, ttlMs }: { holder: string; ttlMs: number }): Promise<boolean> {
    if (this.#held && this.#held.expiresAt > this.now()) return false;
    this.#held = { holder, expiresAt: this.now() + ttlMs };
    return true;
  }

  async release({ holder }: { holder: string }): Promise<void> {
    if (this.#held?.holder === holder) this.#held = undefined;
  }
}
