import type {
  PiiRedactionOutcomeCount,
  PiiRedactionUsageCount,
} from "@langwatch/data-privacy-contract";

import type { PiiModelDay } from "../../rules/pii-model-financing.rules.ts";
import {
  addedUsage,
  usageKeyOf,
  utcDaysOf,
  utcDayStartOf,
} from "../../rules/pii-redaction-outcome.rules.ts";
import {
  type PiiCheckCharacters,
  PiiRedactionOutcomeRepository,
  type PiiRedactionOutcomeTally,
} from "../pii-redaction-outcome.repository.ts";

/** In-memory twin of the Postgres daily outcome and usage tallies. */
export class MemoryPiiRedactionOutcomeRepository extends PiiRedactionOutcomeRepository {
  private readonly outcomes = new Map<string, PiiRedactionOutcomeCount>();
  private readonly usage = new Map<string, PiiRedactionOutcomeTally>();

  static create(): MemoryPiiRedactionOutcomeRepository {
    return new MemoryPiiRedactionOutcomeRepository();
  }

  async addTallies(tallies: readonly PiiRedactionOutcomeTally[]): Promise<void> {
    for (const tally of tallies) {
      const key = usageKeyOf(tally);
      const known = this.usage.get(key);
      this.usage.set(key, known ? addedUsage({ row: known, more: tally }) : { ...tally });
      if (tally.use !== "trace_masking" || tally.batches === 0) continue;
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
    return inRange({ rows: [...this.usage.values()], range })
      .filter((row) => row.batches > 0)
      .map(({ freeCharacters: _characters, freeCostNanoUsd: _cost, ...count }) => count)
      .toSorted(
        (a, b) =>
          a.day - b.day ||
          a.organizationId.localeCompare(b.organizationId) ||
          a.use.localeCompare(b.use) ||
          a.outcome.localeCompare(b.outcome),
      );
  }

  async findModelDays({
    organizationId,
    ...range
  }: {
    organizationId: string;
    since: number;
    until: number;
  }): Promise<PiiModelDay[]> {
    const days = new Map<number, PiiModelDay>();
    for (const row of inRange({ rows: [...this.usage.values()], range })) {
      const capped = row.outcome === "financing_capped";
      if (row.organizationId !== organizationId || (row.outcome !== "ok" && !capped)) continue;
      const known = days.get(row.day);
      const forTraces = row.use === "trace_masking";
      const freeCharacters = capped ? row.characters : row.freeCharacters;
      days.set(row.day, {
        day: row.day,
        characters: (known?.characters ?? 0) + (forTraces ? row.characters : 0),
        freeCharacters: (known?.freeCharacters ?? 0) + (forTraces ? freeCharacters : 0),
        freeCostNanoUsd: (known?.freeCostNanoUsd ?? 0) + (capped ? 0 : row.freeCostNanoUsd),
      });
    }
    return [...days.values()].toSorted((a, b) => a.day - b.day);
  }

  async sumCheckCharacters({
    organizationId,
    ...range
  }: {
    organizationId: string;
    since: number;
    until: number;
  }): Promise<PiiCheckCharacters> {
    const answered = inRange({ rows: [...this.usage.values()], range }).filter(
      (row) =>
        row.organizationId === organizationId &&
        row.use !== "trace_masking" &&
        (row.outcome === "ok" || row.outcome === "held"),
    );
    const sumOf = (rows: PiiRedactionOutcomeTally[]) =>
      rows.reduce((total, row) => total + row.characters, 0);
    return {
      characters: sumOf(answered),
      evaluatorCharacters: sumOf(answered.filter((row) => row.use === "evaluator")),
      guardrailCharacters: sumOf(answered.filter((row) => row.use === "guardrail")),
    };
  }

  async hasCheckUse({
    organizationId,
    until,
  }: {
    organizationId: string;
    until: number;
  }): Promise<boolean> {
    return [...this.usage.values()].some(
      (row) =>
        row.organizationId === organizationId &&
        (row.use === "evaluator" || row.use === "guardrail") &&
        (row.batches > 0 || row.characters > 0) &&
        row.day < utcDayStartOf(until),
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
