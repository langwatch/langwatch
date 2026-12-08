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

  record(input: BlockedSignUpRecord): Promise<void> {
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
