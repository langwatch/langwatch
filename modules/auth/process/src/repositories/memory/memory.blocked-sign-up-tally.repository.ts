import {
  BLOCKED_SIGN_UPS_KEPT_PER_MINUTE,
  type BlockedSignUpEntry,
  type BlockedSignUpTally,
  type BlockedSignUpTallyRepository,
} from "../blocked-sign-up-tally.repository.ts";

/** Minutes kept behind the newest, like the Redis keys' expiry. */
const MINUTES_KEPT = 10;

/** The Redis tally's memory twin: one process's count per minute. */
export class MemoryBlockedSignUpTallyRepository implements BlockedSignUpTallyRepository {
  static create(): MemoryBlockedSignUpTallyRepository {
    return new MemoryBlockedSignUpTallyRepository();
  }

  readonly #minutes = new Map<number, { count: number; kept: BlockedSignUpEntry[] }>();

  record(input: Readonly<{ minute: number; blocked: BlockedSignUpEntry }>): Promise<number> {
    const tally = this.#minutes.get(input.minute) ?? { count: 0, kept: [] };
    tally.count += 1;
    if (tally.count > 1 && tally.kept.length < BLOCKED_SIGN_UPS_KEPT_PER_MINUTE) {
      tally.kept.push(input.blocked);
    }
    this.#minutes.set(input.minute, tally);
    for (const minute of this.#minutes.keys()) {
      if (minute < input.minute - MINUTES_KEPT) this.#minutes.delete(minute);
    }
    return Promise.resolve(tally.count);
  }

  rest(input: Readonly<{ minute: number }>): Promise<BlockedSignUpTally> {
    const tally = this.#minutes.get(input.minute);
    return Promise.resolve({
      total: Math.max(0, (tally?.count ?? 0) - 1),
      blocked: [...(tally?.kept ?? [])],
    });
  }
}
