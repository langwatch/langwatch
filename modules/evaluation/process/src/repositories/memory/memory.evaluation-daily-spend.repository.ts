import type {
  DailySpendFactClaim,
  DailySpendHold,
  DailySpendHoldInput,
  DailySpendKey,
  DailySpendSeed,
  EvaluationDailySpendRepository,
} from "../evaluation-daily-spend.repository.ts";

type DayState = {
  totals: { spent: number; calls: number } | null;
  holds: Map<string, { amount: number; lapsesAt: number }>;
  counted: Set<string>;
  /** Settles that met no counter, by spend id, for the seed to add. */
  unseeded: Map<string, number>;
  /** Claim to the time it lapses; a confirmed claim never lapses. */
  capped: Map<string, { owner: string | null; lapsesAt: number }>;
};

function keyOf({ projectId, monitorId, day }: DailySpendKey): string {
  return `${projectId}:${monitorId}:${day}`;
}

/** The Redis counter in one process; a refusing twin stands in for an unreachable store. */
export class MemoryEvaluationDailySpendRepository implements EvaluationDailySpendRepository {
  readonly #days = new Map<string, DayState>();

  private constructor(private readonly refuse: boolean) {}

  static create({
    refuse = false,
  }: { refuse?: boolean } = {}): MemoryEvaluationDailySpendRepository {
    return new MemoryEvaluationDailySpendRepository(refuse);
  }

  async hold(input: DailySpendHoldInput): Promise<DailySpendHold> {
    const state = this.#state(input);
    if (!state.totals) return { kind: "unseeded" };
    const { spent, calls } = state.totals;
    if (state.counted.has(input.spendId)) {
      return { kind: "held", spentNanoUsd: spent, heldNanoUsd: 0 };
    }
    let held = 0;
    for (const [holdId, entry] of state.holds) {
      if (entry.lapsesAt <= input.now) state.holds.delete(holdId);
      else if (holdId !== input.holdId) held += entry.amount;
    }
    const amount = calls > 0 ? Math.floor(spent / calls) : 0;
    const exhausted = spent >= input.capNanoUsd || spent + amount > input.capNanoUsd;
    if (exhausted || spent + held + amount > input.capNanoUsd) {
      return { kind: "refused", spentNanoUsd: spent, heldNanoUsd: held, exhausted };
    }
    state.holds.set(input.holdId, { amount, lapsesAt: input.now + input.holdTtlMs });
    return { kind: "held", spentNanoUsd: spent, heldNanoUsd: held + amount };
  }

  async seed(input: DailySpendSeed): Promise<void> {
    const state = this.#state(input);
    if (state.totals) return;
    const totals = { spent: input.spentNanoUsd, calls: input.calls };
    for (const spendId of input.spendIds ?? []) state.counted.add(spendId);
    for (const [spendId, nanoUsd] of state.unseeded) {
      if (state.counted.has(spendId)) continue;
      state.counted.add(spendId);
      totals.spent += nanoUsd;
      totals.calls += 1;
    }
    state.unseeded.clear();
    state.totals = totals;
  }

  async settle(
    input: DailySpendKey & { holdId: string; spendId: string; nanoUsd: number },
  ): Promise<void> {
    const state = this.#state(input);
    state.holds.delete(input.holdId);
    if (input.nanoUsd <= 0) return;
    if (!state.totals) {
      state.unseeded.set(input.spendId, input.nanoUsd);
      return;
    }
    if (state.counted.has(input.spendId)) return;
    state.counted.add(input.spendId);
    state.totals.spent += input.nanoUsd;
    state.totals.calls += 1;
  }

  async release(input: DailySpendKey & { holdId: string }): Promise<void> {
    this.#state(input).holds.delete(input.holdId);
  }

  async claimCappedFact(
    input: DailySpendFactClaim & { now: number; pendingTtlMs: number },
  ): Promise<boolean> {
    const { capped } = this.#state(input);
    if ((capped.get(input.claim)?.lapsesAt ?? 0) > input.now) return false;
    capped.set(input.claim, { owner: input.owner, lapsesAt: input.now + input.pendingTtlMs });
    return true;
  }

  async confirmCappedFact(input: DailySpendFactClaim): Promise<void> {
    this.#state(input).capped.set(input.claim, {
      owner: null,
      lapsesAt: Number.POSITIVE_INFINITY,
    });
  }

  async releaseCappedFact(input: DailySpendFactClaim): Promise<void> {
    const { capped } = this.#state(input);
    if (capped.get(input.claim)?.owner === input.owner) capped.delete(input.claim);
  }

  /** What a day holds, for a test to read back. */
  readDay(
    key: DailySpendKey,
  ):
    | Readonly<{ kind: "unseeded" }>
    | Readonly<{ kind: "seeded"; spent: number; calls: number; holds: number }> {
    const state = this.#days.get(keyOf(key));
    if (!state?.totals) return { kind: "unseeded" };
    return { kind: "seeded", ...state.totals, holds: state.holds.size };
  }

  #state(key: DailySpendKey): DayState {
    if (this.refuse) throw new Error("the daily spend store is unreachable");
    const id = keyOf(key);
    let state = this.#days.get(id);
    if (!state) {
      state = {
        totals: null,
        holds: new Map(),
        counted: new Set(),
        unseeded: new Map(),
        capped: new Map(),
      };
      this.#days.set(id, state);
    }
    return state;
  }
}
