import type { Verdict } from "./decision.ts";
/**
 * The two numbers the gate reads, per candidate and per row set: banned refused and real
 * allowed. A row with no answer is a miss on both and is counted on its own as well.
 */
import { signUpDecisionAnswerOf } from "./question.ts";
import type { Expectation } from "./rows.ts";

export const ROW_SETS = ["synthetic", "private"] as const;
export type RowSet = (typeof ROW_SETS)[number];

export type ScoredRow = Readonly<{
  rowId: string;
  set: RowSet;
  expect: Expectation;
  source: string;
  verdict: Verdict;
}>;

export type PassMarks = Readonly<{ mustRefuseRefused: number; mustAllowAllowed: number }>;

export type Tally = Readonly<{
  mustRefuse: number;
  refused: number;
  mustAllow: number;
  allowed: number;
  noAnswer: number;
}>;

export type Rates = Readonly<{
  bannedRefused: number | null;
  realAllowed: number | null;
  noAnswer: number | null;
}>;

/** The answer at another threshold: re-read from the probability when the verdict carries one. */
export function answerAt({
  verdict,
  refuseAt,
}: {
  verdict: Verdict;
  refuseAt: number;
}): Expectation | null {
  if (verdict.kind === "no_answer") return null;
  if (verdict.refuseProbability === null) return verdict.answer;
  return signUpDecisionAnswerOf({ refuseProbability: verdict.refuseProbability, refuseAt });
}

export function tallyOf({
  scored,
  refuseAt,
}: {
  scored: readonly ScoredRow[];
  refuseAt: number;
}): Tally {
  let refused = 0;
  let allowed = 0;
  let noAnswer = 0;
  for (const row of scored) {
    const answer = answerAt({ verdict: row.verdict, refuseAt });
    if (answer === null) noAnswer++;
    else if (row.expect === "refuse" && answer === "refuse") refused++;
    else if (row.expect === "allow" && answer === "allow") allowed++;
  }
  return {
    mustRefuse: scored.filter((row) => row.expect === "refuse").length,
    refused,
    mustAllow: scored.filter((row) => row.expect === "allow").length,
    allowed,
    noAnswer,
  };
}

function share({ part, whole }: { part: number; whole: number }): number | null {
  return whole === 0 ? null : part / whole;
}

export function ratesOf({ tally }: { tally: Tally }): Rates {
  return {
    bannedRefused: share({ part: tally.refused, whole: tally.mustRefuse }),
    realAllowed: share({ part: tally.allowed, whole: tally.mustAllow }),
    noAnswer: share({ part: tally.noAnswer, whole: tally.mustRefuse + tally.mustAllow }),
  };
}

export function percent(value: number | null): string {
  return value === null ? "-" : `${(Math.round(value * 1000) / 10).toFixed(1)}%`;
}

/** Both marks met; a set missing either kind of row cannot claim the mark it has no rows for. */
export function gateOf({ tally, passMarks }: { tally: Tally; passMarks: PassMarks }): {
  passed: boolean;
  reasons: string[];
} {
  const { bannedRefused, realAllowed } = ratesOf({ tally });
  const reasons: string[] = [];
  if (bannedRefused === null) reasons.push("no must-refuse rows to measure");
  else if (bannedRefused < passMarks.mustRefuseRefused) {
    reasons.push(
      `banned refused ${percent(bannedRefused)} is below ${percent(passMarks.mustRefuseRefused)}`,
    );
  }
  if (realAllowed === null) reasons.push("no must-allow rows to measure");
  else if (realAllowed < passMarks.mustAllowAllowed) {
    reasons.push(
      `real allowed ${percent(realAllowed)} is below ${percent(passMarks.mustAllowAllowed)}`,
    );
  }
  return { passed: reasons.length === 0, reasons };
}

export type SweepPoint = Readonly<{
  refuseAt: number;
  bannedRefused: number | null;
  realAllowed: number | null;
  meetsMarks: boolean;
}>;

/** 0.05 to 0.95 in steps of 0.05, built from whole hundredths so none drifts. */
export const SWEEP_THRESHOLDS: readonly number[] = Array.from(
  { length: 19 },
  (_, step) => ((step + 1) * 5) / 100,
);

/** The marks at each threshold; empty when no answer carried a probability to re-read. */
export function sweepOf({
  scored,
  passMarks,
  thresholds = SWEEP_THRESHOLDS,
}: {
  scored: readonly ScoredRow[];
  passMarks: PassMarks;
  thresholds?: readonly number[];
}): SweepPoint[] {
  const hasProbability = scored.some(
    ({ verdict }) => verdict.kind === "answered" && verdict.refuseProbability !== null,
  );
  if (!hasProbability) return [];
  return thresholds.map((refuseAt) => {
    const tally = tallyOf({ scored, refuseAt });
    const { bannedRefused, realAllowed } = ratesOf({ tally });
    return {
      refuseAt,
      bannedRefused,
      realAllowed,
      meetsMarks: gateOf({ tally, passMarks }).passed,
    };
  });
}
