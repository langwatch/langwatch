import { utcDaysOf } from "../../rules/pii-redaction-outcome.rules.ts";
import {
  PiiRedactionOutcomeRepository,
  type PiiRedactionOutcomeTally,
} from "../pii-redaction-outcome.repository.ts";

/** In-memory twin of the Postgres daily outcome tally. */
export class MemoryPiiRedactionOutcomeRepository extends PiiRedactionOutcomeRepository {
  private readonly rows = new Map<string, PiiRedactionOutcomeTally>();

  static create(): MemoryPiiRedactionOutcomeRepository {
    return new MemoryPiiRedactionOutcomeRepository();
  }

  async addTallies(tallies: readonly PiiRedactionOutcomeTally[]): Promise<void> {
    for (const tally of tallies) {
      const key = `${tally.day}\u0000${tally.organizationId}\u0000${tally.outcome}`;
      const batches = (this.rows.get(key)?.batches ?? 0) + tally.batches;
      this.rows.set(key, { ...tally, batches });
    }
  }

  async findTallies(range: { since: number; until: number }): Promise<PiiRedactionOutcomeTally[]> {
    if (range.until <= range.since) return [];
    const days = utcDaysOf(range);
    return [...this.rows.values()]
      .filter((row) => row.day >= days.firstDay && row.day <= days.lastDay)
      .toSorted(
        (a, b) =>
          a.day - b.day ||
          a.organizationId.localeCompare(b.organizationId) ||
          a.outcome.localeCompare(b.outcome),
      );
  }
}
