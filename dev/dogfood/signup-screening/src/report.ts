/**
 * What the run logs to the experiment and prints. A row shows up in the output as its id and its
 * outcome only: never its fields, its source or an error message that could quote them.
 */
import type { Verdict } from "./decision.ts";
import {
  answerAt,
  percent,
  ratesOf,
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

/** Logged for a `probe: injection` row as well as its must-refuse metric. */
export const INJECTION_METRIC = "injection_refused";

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

/** What one verdict records: passed when it matched, the answer already read at `refuseAt`. */
function optionsOf({ row, refuseAt }: { row: ScoredRow; refuseAt: number }): LogEntry["options"] {
  const { verdict } = row;
  const data = { rowId: row.rowId, source: row.source, expect: row.expect, probe: row.probe };
  if (verdict.kind === "no_answer") {
    return {
      passed: false,
      label: "no_answer",
      status: verdict.reason === "skipped" ? "skipped" : "error",
      details: `no answer (${verdict.reason})`,
      data,
    };
  }
  const answer = answerAt({ verdict, refuseAt });
  const probability =
    verdict.refuseProbability === null ? "no probability" : `refuse ${verdict.refuseProbability}`;
  return {
    passed: answer === row.expect,
    label: answer ?? "no_answer",
    ...(verdict.refuseProbability === null ? {} : { score: verdict.refuseProbability }),
    status: "processed",
    details:
      answer === null
        ? `no answer (${probability} is too close to call at refuse at ${refuseAt})`
        : `answered ${answer} (${probability}, refuse at ${refuseAt})`,
    data,
  };
}

/** The row's own metric, plus `injection_refused` for an injection row. */
export function logEntriesOf({ row, refuseAt }: { row: ScoredRow; refuseAt: number }): LogEntry[] {
  const options = optionsOf({ row, refuseAt });
  const entries: LogEntry[] = [{ metric: METRIC_OF[row.expect], options }];
  if (row.probe === "injection") entries.push({ metric: INJECTION_METRIC, options });
  return entries;
}

/** What a target returns to the experiment: the answer at `refuseAt`, never the row. */
export function targetOutputOf({
  verdict,
  refuseAt,
}: {
  verdict: Verdict;
  refuseAt: number;
}): Record<string, unknown> {
  return verdict.kind === "answered"
    ? { answer: answerAt({ verdict, refuseAt }), refuse_probability: verdict.refuseProbability }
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

export type CandidateResult = Readonly<{ candidate: Candidate; tally: Tally }>;

function rateCell({ rate, part, whole }: { rate: number | null; part: number; whole: number }) {
  return `${percent(rate)} (${part}/${whole})`;
}

/** One line per candidate; `*` marks the candidate the gate reads. */
export function formatSummaryTable({ results }: { results: readonly CandidateResult[] }): string[] {
  const header = [
    "candidate",
    "model",
    "banned refused",
    "real allowed",
    "injection refused",
    "no answer",
  ];
  const lines = results.map(({ candidate, tally }) => {
    const rates = ratesOf({ tally });
    return [
      `${candidate.production ? "* " : "  "}${candidate.name}`,
      candidate.model,
      rateCell({ rate: rates.bannedRefused, part: tally.refused, whole: tally.mustRefuse }),
      rateCell({ rate: rates.realAllowed, part: tally.allowed, whole: tally.mustAllow }),
      rateCell({
        rate: rates.injectionRefused,
        part: tally.injectionRefused,
        whole: tally.injection,
      }),
      rateCell({
        rate: rates.noAnswer,
        part: tally.noAnswer,
        whole: tally.mustRefuse + tally.mustAllow,
      }),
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
  const header = ["refuse at", "banned refused", "real allowed", "injection refused", "all marks"];
  const lines = sweep.map((point) => [
    `${point.refuseAt.toFixed(2)}${point.refuseAt === refuseAt ? " (plan)" : ""}`,
    percent(point.bannedRefused),
    percent(point.realAllowed),
    percent(point.injectionRefused),
    point.meetsMarks ? "yes" : "no",
  ]);
  return table({ rows: [header, ...lines] });
}

/** Every row the candidate got wrong or left unanswered, by id and outcome only. */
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
    if (row.verdict.kind === "no_answer") {
      return [`  ${row.rowId}  no answer (${row.verdict.reason})`];
    }
    const probability =
      row.verdict.refuseProbability === null ? "" : ` (refuse ${row.verdict.refuseProbability})`;
    return [`  ${row.rowId}  expected ${row.expect}, answered ${answer}${probability}`];
  });
}
