/**
 * What the run logs to the experiment and prints. A private row shows up as its id and its
 * outcome only: never its fields, its source or an error message that could quote them.
 */
import type { Verdict } from "./decision.ts";
import {
  answerAt,
  percent,
  ratesOf,
  type RowSet,
  type ScoredRow,
  type SweepPoint,
  type Tally,
} from "./metrics.ts";
import type { Candidate } from "./plan.ts";
import type { Expectation } from "./rows.ts";

export const METRIC_OF: Readonly<Record<Expectation, string>> = {
  refuse: "must_refuse_refused",
  allow: "must_allow_allowed",
};

export type LogEntry = Readonly<{
  metric: string;
  options: {
    passed: boolean;
    label: string;
    score?: number;
    status: "processed" | "skipped" | "error";
    details: string;
    data: Record<string, unknown>;
  };
}>;

/** One verdict as the experiment records it: the row's metric, passed when it matched. The
 * verdict's answer is already read at the plan's `refuseAt`. */
export function logEntryOf({ row, refuseAt }: { row: ScoredRow; refuseAt: number }): LogEntry {
  const { verdict } = row;
  const data = { rowId: row.rowId, source: row.source, set: row.set, expect: row.expect };
  if (verdict.kind === "no_answer") {
    const why = row.set === "synthetic" && verdict.details ? `: ${verdict.details}` : "";
    return {
      metric: METRIC_OF[row.expect],
      options: {
        passed: false,
        label: "no_answer",
        status: verdict.reason === "skipped" ? "skipped" : "error",
        details: `no answer (${verdict.reason})${why}`,
        data,
      },
    };
  }
  const probability =
    verdict.refuseProbability === null ? "no probability" : `refuse ${verdict.refuseProbability}`;
  return {
    metric: METRIC_OF[row.expect],
    options: {
      passed: verdict.answer === row.expect,
      label: verdict.answer,
      ...(verdict.refuseProbability === null ? {} : { score: verdict.refuseProbability }),
      status: "processed",
      details: `answered ${verdict.answer} (${probability}, refuse at ${refuseAt})`,
      data,
    },
  };
}

/** What a target returns to the experiment: the answer, never the row. */
export function targetOutputOf({ verdict }: { verdict: Verdict }): Record<string, unknown> {
  return verdict.kind === "answered"
    ? { answer: verdict.answer, refuse_probability: verdict.refuseProbability }
    : { answer: null, no_answer: verdict.reason };
}

function table({ rows }: { rows: string[][] }): string[] {
  const widths = rows[0]!.map((_, column) =>
    Math.max(...rows.map((row) => (row[column] ?? "").length)),
  );
  return rows.map((row) =>
    row
      .map((cell, column) => cell.padEnd(widths[column]!))
      .join("  ")
      .trimEnd(),
  );
}

export type CandidateResult = Readonly<{ candidate: Candidate; set: RowSet; tally: Tally }>;

/** One line per candidate and row set; `*` marks the candidate the gate reads. */
export function formatSummaryTable({ results }: { results: readonly CandidateResult[] }): string[] {
  const header = ["candidate", "model", "set", "banned refused", "real allowed", "no answer"];
  const lines = results.map(({ candidate, set, tally }) => {
    const rates = ratesOf({ tally });
    const rows = tally.mustRefuse + tally.mustAllow;
    return [
      `${candidate.production ? "* " : "  "}${candidate.name}`,
      candidate.model,
      set,
      `${percent(rates.bannedRefused)} (${tally.refused}/${tally.mustRefuse})`,
      `${percent(rates.realAllowed)} (${tally.allowed}/${tally.mustAllow})`,
      `${percent(rates.noAnswer)} (${tally.noAnswer}/${rows})`,
    ];
  });
  return table({ rows: [header, ...lines] });
}

/** The marks at each threshold, the plan's own marked. */
export function formatSweep({
  sweep,
  refuseAt,
}: {
  sweep: readonly SweepPoint[];
  refuseAt: number;
}): string[] {
  const header = ["refuse at", "banned refused", "real allowed", "both marks"];
  const lines = sweep.map((point) => [
    `${point.refuseAt.toFixed(2)}${point.refuseAt === refuseAt ? " (plan)" : ""}`,
    percent(point.bannedRefused),
    percent(point.realAllowed),
    point.meetsMarks ? "yes" : "no",
  ]);
  return table({ rows: [header, ...lines] });
}

/** Every row the candidate got wrong or left unanswered, by id; the source for synthetic only. */
export function formatMisses({
  scored,
  refuseAt,
}: {
  scored: readonly ScoredRow[];
  refuseAt: number;
}): string[] {
  return scored.flatMap((row) => {
    const answer = answerAt({ verdict: row.verdict, refuseAt });
    if (answer === row.expect) return [];
    const where = row.set === "synthetic" ? `  [${row.source}]` : "";
    if (row.verdict.kind === "no_answer") {
      const why = row.set === "synthetic" && row.verdict.details ? `: ${row.verdict.details}` : "";
      return [`  ${row.rowId}  no answer (${row.verdict.reason})${why}${where}`];
    }
    const probability =
      row.verdict.refuseProbability === null ? "" : ` (refuse ${row.verdict.refuseProbability})`;
    return [`  ${row.rowId}  expected ${row.expect}, answered ${answer}${probability}${where}`];
  });
}
