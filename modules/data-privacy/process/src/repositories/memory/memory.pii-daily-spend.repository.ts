import { PiiDailySpendRepository, type PiiSpendDay } from "../pii-daily-spend.repository.ts";

/** In-memory twin of the Redis daily spend. */
export class MemoryPiiDailySpendRepository extends PiiDailySpendRepository {
  readonly #spent = new Map<string, number>();

  static create(): MemoryPiiDailySpendRepository {
    return new MemoryPiiDailySpendRepository();
  }

  async reserve({
    amountNanoUsd,
    limitNanoUsd,
    ...day
  }: PiiSpendDay & { amountNanoUsd: number; limitNanoUsd: number }): Promise<boolean> {
    const spent = this.#spentOn(day) + amountNanoUsd;
    if (spent > limitNanoUsd) return false;
    this.#spent.set(keyOf(day), spent);
    return true;
  }

  async settle({
    reservedNanoUsd,
    costNanoUsd,
    ...day
  }: PiiSpendDay & { reservedNanoUsd: number; costNanoUsd: number }): Promise<void> {
    this.#spent.set(keyOf(day), Math.max(0, this.#spentOn(day) + costNanoUsd - reservedNanoUsd));
  }

  #spentOn(day: PiiSpendDay): number {
    return this.#spent.get(keyOf(day)) ?? 0;
  }
}

function keyOf({ organizationId, day }: PiiSpendDay): string {
  return `${organizationId}:${day}`;
}
