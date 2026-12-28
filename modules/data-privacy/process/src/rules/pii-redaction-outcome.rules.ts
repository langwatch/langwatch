/**
 * Pure day arithmetic for the PII redaction outcome tally: UTC day starts and the days a range
 * touches. Spec: modules/data-privacy/specs/pii-redaction-outcome-tally.feature
 */
const DAY_MS = 24 * 60 * 60 * 1000;

/** The start of the UTC day `ms` falls in, epoch ms. */
export function utcDayStartOf(ms: number): number {
  return Math.floor(ms / DAY_MS) * DAY_MS;
}

/** The first and last UTC day a non-empty half-open range touches. */
export function utcDaysOf({ since, until }: { since: number; until: number }): {
  firstDay: number;
  lastDay: number;
} {
  return { firstDay: utcDayStartOf(since), lastDay: utcDayStartOf(Math.max(since, until - 1)) };
}

/** The figures a usage row sums. */
export const PII_REDACTION_USAGE_FIGURES = [
  "batches",
  "texts",
  "characters",
  "calls",
  "heldTexts",
  "heldCalls",
  "oversizedBatches",
] as const;

export type PiiRedactionUsageFigures = Record<(typeof PII_REDACTION_USAGE_FIGURES)[number], number>;

/** What the day's unpriced calls would be billed for, and what they cost LangWatch. */
const PII_FREE_CALL_FIGURES = ["freeCharacters", "freeCostNanoUsd"] as const;

export type PiiFreeCallFigures = Record<(typeof PII_FREE_CALL_FIGURES)[number], number>;

/** Everything one tally row sums. */
export type PiiRedactionTallyFigures = PiiRedactionUsageFigures & PiiFreeCallFigures;

/** Two rows' figures added, the first row's keys kept. */
export function addedUsage<Row extends PiiRedactionTallyFigures>({
  row,
  more,
}: {
  row: Row;
  more: PiiRedactionTallyFigures;
}): Row {
  const sum = { ...row };
  for (const figure of PII_REDACTION_USAGE_FIGURES) sum[figure] = row[figure] + more[figure];
  for (const figure of PII_FREE_CALL_FIGURES) sum[figure] = row[figure] + more[figure];
  return sum;
}

/** Outcomes of a batch sent whole that reached the model: one call was made. */
const SENT_WHOLE_OUTCOMES: ReadonlySet<string> = new Set(["ok", "timeout", "throttled", "error"]);

/**
 * A usage line's sizes for the tally. `calls` is the line's planned split calls, else one for a
 * batch sent whole that reached the model, else zero (held, or refused before a call).
 */
export function usageSizesOf({
  line,
  outcome,
}: {
  line: Readonly<{
    texts?: number | undefined;
    characters?: number | undefined;
    held?: number | undefined;
    calls?: number | undefined;
    heldCalls?: number | undefined;
    oversized?: true | undefined;
  }>;
  outcome: string;
}): Omit<PiiRedactionUsageFigures, "batches"> {
  return {
    texts: line.texts ?? 0,
    characters: line.characters ?? 0,
    calls: line.calls ?? (SENT_WHOLE_OUTCOMES.has(outcome) ? 1 : 0),
    heldTexts: line.held ?? 0,
    heldCalls: line.heldCalls ?? 0,
    oversizedBatches: line.oversized ? 1 : 0,
  };
}

/** The key one usage row is summed under. */
export function usageKeyOf(row: {
  day: number;
  organizationId: string;
  use: string;
  outcome: string;
}): string {
  return `${row.day}\u0000${row.organizationId}\u0000${row.use}\u0000${row.outcome}`;
}
