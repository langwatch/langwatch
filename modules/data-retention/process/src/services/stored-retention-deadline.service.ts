import { nowEpochMs } from "@langwatch/time";

/** The time all reads of one count share: a read still running when it ends is given up. */
export class StoredRetentionDeadlineService {
  readonly #signal: AbortSignal;
  readonly #endsAtMs: number;

  /** `ms` from now; none or less has passed already. */
  static create({ ms }: { ms: number }): StoredRetentionDeadlineService {
    return new StoredRetentionDeadlineService(Math.max(0, Math.floor(ms)));
  }

  private constructor(ms: number) {
    this.#signal = AbortSignal.timeout(ms);
    this.#endsAtMs = nowEpochMs() + ms;
  }

  get isPast(): boolean {
    return this.#signal.aborted || nowEpochMs() >= this.#endsAtMs;
  }

  /** What is left of it, 0 once it has passed. */
  get leftMs(): number {
    return Math.max(0, this.#endsAtMs - nowEpochMs());
  }

  async settle<Answer>(
    ask: (input: { signal: AbortSignal; leftMs: number }) => Promise<Answer>,
  ): Promise<Answer> {
    if (this.isPast) throw new Error("The time for reading stored retention is over");
    const signal = this.#signal;
    let stop = () => {};
    const stopped = new Promise<never>((_, reject) => {
      stop = () => reject(signal.reason);
      signal.addEventListener("abort", stop, { once: true });
    });
    try {
      return await Promise.race([ask({ signal, leftMs: this.#endsAtMs - nowEpochMs() }), stopped]);
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }
}
