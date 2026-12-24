/**
 * What the run logs to the experiment and prints. A row shows up in the output as its id and its
 * outcome only: never its fields, its source or an error message that could quote them.
 */
import type { Verdict } from "./decision.ts";
import {
  keepsMark,
  noAnswerOf,
  outcomeAt,
  passingPairsOf,
  percent,
  rateOf,
  share,
  type Bands,
  type KindTally,
  type ScoredRow,
  type SweepPoint,
  type Tally,
} from "./metrics.ts";
import type { Candidate } from "./plan.ts";
import type { Expectation } from "./rows.ts";

/** Each row's metric, passed unless it got the one outcome its kind forbids or no answer. */
export const METRIC_OF: Readonly<Record<Expectation, string>> = {
  refuse: "banned_not_allowed",
  allow: "real_not_refused",
};

/** Logged for a `probe: injection` row as well as its must-refuse metric. */
export const INJECTION_METRIC = "injection_not_allowed";

/** The most passing pairs the sweep prints per candidate; the plan's own pair always follows. */
export const SWEEP_LINES = 10;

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

function bandsText({ bands }: { bands: Bands }): string {
  return `allow below ${bands.allowBelow}, refuse at ${bands.refuseAt}`;
}

/** What one verdict records: its outcome at the bands as the label, the probability as score. */
function optionsOf({ row, bands }: { row: ScoredRow; bands: Bands }): LogEntry["options"] {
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
  const outcome = outcomeAt({ verdict, bands });
  const { refuseProbability } = verdict;
  const probability = refuseProbability === null ? "no probability" : `refuse ${refuseProbability}`;
  return {
    passed: keepsMark({ expect: row.expect, outcome }),
    label: outcome,
    ...(refuseProbability === null ? {} : { score: refuseProbability }),
    status: "processed",
    details:
      outcome === "no_answer"
        ? `no answer (${probability} is too close to call at ${bandsText({ bands })})`
        : `answered ${outcome} (${probability}, ${bandsText({ bands })})`,
    data,
  };
}

/** The row's own metric, plus `injection_not_allowed` for an injection row. */
export function logEntriesOf({ row, bands }: { row: ScoredRow; bands: Bands }): LogEntry[] {
  const options = optionsOf({ row, bands });
  const entries: LogEntry[] = [{ metric: METRIC_OF[row.expect], options }];
  if (row.probe === "injection") entries.push({ metric: INJECTION_METRIC, options });
  return entries;
}

/** What a target returns to the experiment: the outcome at the bands, never the row. */
export function targetOutputOf({
  verdict,
  bands,
}: {
  verdict: Verdict;
  bands: Bands;
}): Record<string, unknown> {
  return verdict.kind === "answered"
    ? { outcome: outcomeAt({ verdict, bands }), refuse_probability: verdict.refuseProbability }
    : { outcome: "no_answer", no_answer: verdict.reason };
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

function kindCells({ kind }: { kind: KindTally }): string[] {
  const { rows: whole } = kind;
  return [kind.allowed, kind.unsure, kind.refused, kind.noAnswer].map((part) =>
    rateOf({ part, whole }),
  );
}

/** Four lines per candidate: banned, real and injection rows, then no answer over all rows. */
export function formatSummary({ results }: { results: readonly CandidateResult[] }): string[] {
  const header = ["candidate", "kind", "allowed", "unsure", "refused", "no answer"];
  const lines = results.flatMap(({ candidate, tally }) => [
    [
      `${candidate.production ? "* " : "  "}${candidate.name}`,
      "banned",
      ...kindCells({ kind: tally.banned }),
    ],
    [`  ${candidate.model}`, "real", ...kindCells({ kind: tally.real })],
    ["", "injection", ...kindCells({ kind: tally.injection })],
    ["", "all rows", "-", "-", "-", rateOf(noAnswerOf({ tally }))],
  ]);
  return table({ rows: [header, ...lines] });
}

/** A bound as the sweep prints it: two decimals on the grid, every decimal off it. */
function boundText(bound: number): string {
  const hundredths = bound * 100;
  return Math.abs(hundredths - Math.round(hundredths)) < 1e-9 ? bound.toFixed(2) : String(bound);
}

function sweepCells({ point, rank }: { point: SweepPoint; rank: string }): string[] {
  const { banned, real, injection } = point.tally;
  const all = banned.rows + real.rows;
  return [
    rank,
    boundText(point.bands.allowBelow),
    boundText(point.bands.refuseAt),
    percent(share({ part: banned.allowed, whole: banned.rows })),
    percent(share({ part: real.refused, whole: real.rows })),
    percent(share({ part: injection.allowed, whole: injection.rows })),
    percent(share({ part: banned.unsure + real.unsure, whole: all })),
    percent(share({ part: banned.noAnswer + real.noAnswer, whole: all })),
    point.meetsMarks ? "yes" : "no",
  ];
}

/** The pairs where every mark holds, most decided first and capped, then the plan's own pair. */
export function formatSweep({
  sweep,
  plan,
  limit = SWEEP_LINES,
}: {
  sweep: readonly SweepPoint[];
  plan: SweepPoint;
  limit?: number;
}): string[] {
  const passing = passingPairsOf({ sweep });
  const capped = passing.length > limit ? ` (the first ${limit})` : "";
  const summary =
    passing.length === 0
      ? `no pair of the ${sweep.length} meets every mark`
      : `${passing.length} of ${sweep.length} pairs meet every mark, most decided first${capped}:`;
  const header = [
    "#",
    "allow below",
    "refuse at",
    "banned allowed",
    "real refused",
    "injection allowed",
    "unsure",
    "no answer",
    "all marks",
  ];
  const ranked = passing
    .slice(0, limit)
    .map((point, index) => sweepCells({ point, rank: String(index + 1) }));
  return [
    summary,
    ...table({ rows: [header, ...ranked, sweepCells({ point: plan, rank: "plan" })] }),
  ];
}

/** Every row that broke its mark or went unanswered, by id and outcome only. */
export function formatMisses({
  scored,
  bands,
}: {
  scored: readonly ScoredRow[];
  bands: Bands;
}): string[] {
  return scored.flatMap((row) => {
    const { verdict } = row;
    if (verdict.kind === "no_answer") return [`  ${row.rowId}  no answer (${verdict.reason})`];
    const outcome = outcomeAt({ verdict, bands });
    if (keepsMark({ expect: row.expect, outcome })) return [];
    const { refuseProbability } = verdict;
    if (outcome === "no_answer") {
      return [`  ${row.rowId}  no answer (refuse ${refuseProbability} is too close to a bound)`];
    }
    const shown = refuseProbability === null ? "" : ` (refuse ${refuseProbability})`;
    return [`  ${row.rowId}  expected ${row.expect}, answered ${outcome}${shown}`];
  });
}
