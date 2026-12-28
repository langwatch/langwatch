import {
  type BudgetStanding,
  readingMaxAgeMsOf,
} from "../../../rules/online-evaluation-budget.rules.ts";

/** How many readings one process keeps; the oldest goes first. */
const READINGS_KEPT = 5_000;

type BudgetReading = Readonly<{ readAt: number; standings: readonly BudgetStanding[] }>;

/** The last reading of each bucket, read again once too old. ADR-275. */
export class BudgetReadingCacheService {
  readonly #readings = new Map<string, BudgetReading>();
  readonly #running = new Map<string, Promise<readonly BudgetStanding[]>>();

  static create(): BudgetReadingCacheService {
    return new BudgetReadingCacheService();
  }

  private constructor() {}

  /** A reading young enough to decide, or one read now, which every caller waiting shares. */
  async read({
    key,
    now,
    isFresh = false,
    load,
  }: {
    key: string;
    now: number;
    /** Reads now, whatever the age of the reading kept. */
    isFresh?: boolean | undefined;
    load: () => Promise<readonly BudgetStanding[]>;
  }): Promise<readonly BudgetStanding[]> {
    const kept = this.#readings.get(key);
    const isYoung = kept && now - kept.readAt < readingMaxAgeMsOf(kept.standings);
    if (isYoung && !isFresh) return kept.standings;
    const running = this.#running.get(key);
    if (running && !isFresh) return running;
    // A read begun before this call may miss spend a fresh one has to see.
    if (running) await running.catch(() => []);
    const begunSince = this.#running.get(key);
    if (begunSince) return begunSince;
    const loading = load()
      .then((standings) => {
        this.#keep({ key, reading: { readAt: now, standings } });
        return standings;
      })
      .catch((error: unknown) => {
        // The last reading stands for its normal age again, so a ledger that is down is not asked
        // before every call.
        const last = this.#readings.get(key);
        if (last) this.#keep({ key, reading: { ...last, readAt: now } });
        throw error;
      })
      .finally(() => this.#running.delete(key));
    this.#running.set(key, loading);
    return loading;
  }

  /** The last reading however old, for when a new one could not be had; empty when none. */
  findLast(key: string): readonly (readonly BudgetStanding[])[] {
    const kept = this.#readings.get(key);
    return kept ? [kept.standings] : [];
  }

  #keep({ key, reading }: { key: string; reading: BudgetReading }): void {
    this.#readings.delete(key);
    this.#readings.set(key, reading);
    const [oldest] = this.#readings.keys();
    if (this.#readings.size > READINGS_KEPT && oldest !== undefined) this.#readings.delete(oldest);
  }
}
