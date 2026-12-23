import type {
  PiiRedactionOutcomeCount,
  PiiRedactionUsageCount,
} from "@langwatch/data-privacy-contract";

import { addedUsage, usageKeyOf, utcDaysOf } from "../../rules/pii-redaction-outcome.rules.ts";
import {
  PiiRedactionOutcomeRepository,
  type PiiRedactionOutcomeTally,
} from "../pii-redaction-outcome.repository.ts";

/** In-memory twin of the Postgres daily outcome and usage tallies. */
export class MemoryPiiRedactionOutcomeRepository extends PiiRedactionOutcomeRepository {
  private readonly outcomes = new Map<string, PiiRedactionOutcomeCount>();
  private readonly usage = new Map<string, PiiRedactionUsageCount>();

  static create(): MemoryPiiRedactionOutcomeRepository {
    return new MemoryPiiRedactionOutcomeRepository();
  }

  async addTallies(tallies: readonly PiiRedactionOutcomeTally[]): Promise<void> {
    for (const tally of tallies) {
      const key = usageKeyOf(tally);
      const known = this.usage.get(key);
      this.usage.set(key, known ? addedUsage({ row: known, more: tally }) : { ...tally });
      if (tally.use !== "trace_masking") continue;
      const outcomeKey = `${tally.day}\u0000${tally.organizationId}\u0000${tally.outcome}`;
      const batches = (this.outcomes.get(outcomeKey)?.batches ?? 0) + tally.batches;
      const { day, organizationId, outcome } = tally;
      this.outcomes.set(outcomeKey, { day, organizationId, outcome, batches });
    }
  }

  async findTallies(range: { since: number; until: number }): Promise<PiiRedactionOutcomeCount[]> {
    return inRange({ rows: [...this.outcomes.values()], range }).toSorted(
      (a, b) =>
        a.day - b.day ||
        a.organizationId.localeCompare(b.organizationId) ||
        a.outcome.localeCompare(b.outcome),
    );
  }

  async findUsage(range: { since: number; until: number }): Promise<PiiRedactionUsageCount[]> {
    return inRange({ rows: [...this.usage.values()], range }).toSorted(
      (a, b) =>
        a.day - b.day ||
        a.organizationId.localeCompare(b.organizationId) ||
        a.use.localeCompare(b.use) ||
        a.outcome.localeCompare(b.outcome),
    );
  }
}

function inRange<Row extends { day: number }>({
  rows,
  range,
}: {
  rows: Row[];
  range: { since: number; until: number };
}): Row[] {
  if (range.until <= range.since) return [];
  const days = utcDaysOf(range);
  return rows.filter((row) => row.day >= days.firstDay && row.day <= days.lastDay);
}
