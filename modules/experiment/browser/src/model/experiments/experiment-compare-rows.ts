import { type CompareColumn } from "./experiment-compare-column.ts";
import { verdictOf, type CompareVerdict } from "./experiment-compare-verdict.ts";
import type { ListMetric } from "./experiment-list-metrics.ts";

/** One scorer across the compared columns; a column without it has no value. */
export type CompareScoreRow = {
  key: string;
  metric: ListMetric;
  /** Value per column id; absent where the experiment does not report the scorer. */
  values: Record<string, number | undefined>;
  /** Every column reports it. */
  shared: boolean;
  /** Two scorers of one run share the label: shown apart by id, never ranked. */
  ambiguous: boolean;
  /** Only a shared pass rate carries a verdict, and never an ambiguous one. */
  verdict: CompareVerdict | undefined;
};

export type CompareRows = {
  /** The shared pass rate that leads, else the first shared score, else none. */
  primary: CompareScoreRow | undefined;
  others: CompareScoreRow[];
  /** Scorers some experiments report and others do not, by name. */
  uneven: string[];
};

const byKind = (metric: ListMetric) => (metric.kind === "passRate" ? 0 : 1);

/** Every scorer the ready columns report, pass rates first, each by name. */
export function compareRowsOf(
  ready: CompareColumn[],
  { rank = true }: { rank?: boolean } = {},
): CompareRows {
  const metrics = new Map<string, ListMetric>();
  for (const column of ready) {
    for (const [key, score] of Object.entries(column.scores)) metrics.set(key, score.metric);
  }
  const rows = [...metrics.entries()]
    .toSorted(([, a], [, b]) => byKind(a) - byKind(b) || a.label.localeCompare(b.label))
    .map(([key, metric]): CompareScoreRow => {
      const ambiguous = ready.some((column) => column.scores[key]?.ambiguous === true);
      const shared = ready.every((column) => column.scores[key] !== undefined);
      return {
        key,
        metric,
        values: Object.fromEntries(ready.map((column) => [column.id, column.scores[key]?.value])),
        shared,
        ambiguous,
        verdict:
          rank && shared && !ambiguous && metric.kind === "passRate"
            ? verdictOf({ columns: ready, scoreKey: key })
            : undefined,
      };
    });
  const primary = rows.find((row) => row.shared && !row.ambiguous);
  return {
    primary,
    others: rows.filter((row) => row !== primary),
    uneven: rows.filter((row) => !row.shared).map((row) => row.metric.label),
  };
}
