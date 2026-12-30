import {
  BLOCKED_SIGN_UP_TTL_MS,
  type BlockedSignUpRecord,
  type BlockedSignUpRepository,
} from "../blocked-sign-up.repository.ts";

/** The Redis store's memory twin: one process's records, expired by the clock it was given. */
export class MemoryBlockedSignUpRepository implements BlockedSignUpRepository {
  static create({ now = Date.now }: { now?: () => number } = {}): MemoryBlockedSignUpRepository {
    return new MemoryBlockedSignUpRepository(now);
  }

  readonly #kept = new Map<string, Readonly<{ record: BlockedSignUpRecord; until: number }>>();

  private constructor(private readonly now: () => number) {}

  /** How many records the map still holds, expired or not: what a long-running process keeps. */
  get held(): number {
    return this.#kept.size;
  }

  record(input: BlockedSignUpRecord): Promise<void> {
    // As Redis's TTL would: a record nobody reads again still goes once its 24 hours pass.
    const now = this.now();
    for (const [blockId, kept] of this.#kept) if (kept.until <= now) this.#kept.delete(blockId);
    this.#kept.set(input.blockId, { record: input, until: this.now() + BLOCKED_SIGN_UP_TTL_MS });
    return Promise.resolve();
  }

  find(input: Readonly<{ blockId: string }>): Promise<BlockedSignUpRecord[]> {
    const kept = this.#kept.get(input.blockId);
    if (!kept) return Promise.resolve([]);
    if (kept.until <= this.now()) {
      this.#kept.delete(input.blockId);
      return Promise.resolve([]);
    }
    return Promise.resolve([kept.record]);
  }
}
