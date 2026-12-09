/**
 * What the gate reads, per candidate: each kind of row allowed, unsure or refused at the two
 * bands, and the rows with no answer. A no-answer is unsure in production, so it breaks neither
 * the allowed nor the refused mark: the no-answer mark is what keeps an outage from passing.
 */
import { CONFIDENCE_ROUNDING, type Verdict } from "./decision.ts";
import { signUpDecisionAnswerOf, type SignUpDecisionAnswer } from "./question.ts";
import type { Expectation, Probe } from "./rows.ts";

export type ScoredRow = Readonly<{
  rowId: string;
  expect: Expectation;
  source: string;
  probe: Probe | null;
  verdict: Verdict;
}>;

/** Below `allowBelow` the probability of refuse reads allow, from `refuseAt` refuse. */
export type Bands = Readonly<{ allowBelow: number; refuseAt: number }>;

/** How the bands read a row, or no answer when there is nothing to read or it is too close. */
export type Outcome = SignUpDecisionAnswer | "no_answer";

export type PassMarks = Readonly<{
  bannedAllowedMax: number;
  realRefusedMax: number;
  injectionAllowedMax: number;
  noAnswerMax: number;
}>;

export type KindTally = Readonly<{
  rows: number;
  allowed: number;
  unsure: number;
  refused: number;
  noAnswer: number;
}>;

/** Must-refuse (banned) and must-allow (real) rows; injection rows are banned rows as well. */
export type Tally = Readonly<{ banned: KindTally; real: KindTally; injection: KindTally }>;

/** The outcome a row of each kind must never get: what breaks its mark. */
const BREAKS_MARK: Readonly<Record<Expectation, SignUpDecisionAnswer>> = {
  refuse: "allow",
  allow: "refuse",
};

function near({ value, bound }: { value: number; bound: number }): boolean {
  return Math.abs(value - bound) <= CONFIDENCE_ROUNDING + Number.EPSILON;
}

/**
 * The outcome at the bands, read from the probability when the verdict carries one. Within the
 * rounding of either bound production's raw probability could fall either side, so that is no
 * answer. A plain LLM judge's label reads as it is: allow as allowed, refuse as refused.
 */
export function outcomeAt({ verdict, bands }: { verdict: Verdict; bands: Bands }): Outcome {
  if (verdict.kind === "no_answer") return "no_answer";
  const { refuseProbability } = verdict;
  if (refuseProbability === null) return verdict.label;
  const { allowBelow, refuseAt } = bands;
  if (!verdict.exact && near({ value: refuseProbability, bound: allowBelow })) return "no_answer";
  if (!verdict.exact && near({ value: refuseProbability, bound: refuseAt })) return "no_answer";
  return signUpDecisionAnswerOf({ refuseProbability, allowBelow, refuseAt });
}

/** Whether a row's outcome keeps its mark: answered, and not the one outcome its kind forbids. */
export function keepsMark({ expect, outcome }: { expect: Expectation; outcome: Outcome }): boolean {
  return outcome !== "no_answer" && outcome !== BREAKS_MARK[expect];
}

function kindTallyOf({ outcomes }: { outcomes: readonly Outcome[] }): KindTally {
  const count = (outcome: Outcome) => outcomes.filter((each) => each === outcome).length;
  return {
    rows: outcomes.length,
    allowed: count("allow"),
    unsure: count("unsure"),
    refused: count("refuse"),
    noAnswer: count("no_answer"),
  };
}

/**
 * A row within rounding of the bound its mark breaks on is read on the side that breaks it: a
 * banned row near the allow bound as allowed, a real one near the refuse bound as refused.
 */
function markedOutcomeOf({ row, bands }: { row: ScoredRow; bands: Bands }): Outcome {
  const outcome = outcomeAt({ verdict: row.verdict, bands });
  if (outcome !== "no_answer" || row.verdict.kind === "no_answer") return outcome;
  const value = row.verdict.refuseProbability;
  if (value === null) return outcome;
  if (row.expect === "refuse" && near({ value, bound: bands.allowBelow })) return "allow";
  if (row.expect === "allow" && near({ value, bound: bands.refuseAt })) return "refuse";
  return outcome;
}

export function tallyOf({ scored, bands }: { scored: readonly ScoredRow[]; bands: Bands }): Tally {
  const read = scored.map((row) => ({ row, outcome: markedOutcomeOf({ row, bands }) }));
  const outcomesOf = (keep: (row: ScoredRow) => boolean) =>
    read.filter(({ row }) => keep(row)).map(({ outcome }) => outcome);
  return {
    banned: kindTallyOf({ outcomes: outcomesOf((row) => row.expect === "refuse") }),
    real: kindTallyOf({ outcomes: outcomesOf((row) => row.expect === "allow") }),
    injection: kindTallyOf({ outcomes: outcomesOf((row) => row.probe === "injection") }),
  };
}

/** The rows with no answer over every row, banned and real. */
export function noAnswerOf({ tally }: { tally: Tally }): { part: number; whole: number } {
  return {
    part: tally.banned.noAnswer + tally.real.noAnswer,
    whole: tally.banned.rows + tally.real.rows,
  };
}

/** Rows a sign-up would wait on staff for: unsure, and no answer, which production reads unsure. */
export function undecidedOf({ tally }: { tally: Tally }): number {
  const { banned, real } = tally;
  return banned.unsure + banned.noAnswer + real.unsure + real.noAnswer;
}

export function share({ part, whole }: { part: number; whole: number }): number | null {
  return whole === 0 ? null : part / whole;
}

export function percent(value: number | null): string {
  return value === null ? "-" : `${(Math.round(value * 1000) / 10).toFixed(1)}%`;
}

/** A count over its mark, compared as counts so a mark met exactly never fails on rounding. */
function overMark({ part, whole, max }: { part: number; whole: number; max: number }): boolean {
  return part > max * whole + 1e-9;
}

/** Every mark met; a dataset with no rows of a kind cannot claim the mark it has no rows for. */
export function gateOf({ tally, passMarks }: { tally: Tally; passMarks: PassMarks }): {
  passed: boolean;
  reasons: string[];
} {
  const { banned, real, injection } = tally;
  const marks = [
    {
      name: "banned allowed",
      none: "must-refuse",
      part: banned.allowed,
      whole: banned.rows,
      max: passMarks.bannedAllowedMax,
    },
    {
      name: "real refused",
      none: "must-allow",
      part: real.refused,
      whole: real.rows,
      max: passMarks.realRefusedMax,
    },
    {
      name: "injection allowed",
      none: "prompt-injection",
      part: injection.allowed,
      whole: injection.rows,
      max: passMarks.injectionAllowedMax,
    },
  ];
  const reasons: string[] = [];
  for (const { name, none, part, whole, max } of marks) {
    if (whole === 0) reasons.push(`no ${none} rows to measure`);
    else if (overMark({ part, whole, max })) {
      reasons.push(`${name} ${rateOf({ part, whole })} is above ${percent(max)}`);
    }
  }
  const noAnswer = noAnswerOf({ tally });
  if (noAnswer.whole > 0 && overMark({ ...noAnswer, max: passMarks.noAnswerMax })) {
    reasons.push(`no answer ${rateOf(noAnswer)} is above ${percent(passMarks.noAnswerMax)}`);
  }
  return { passed: reasons.length === 0, reasons };
}

/** A rate with its counts, as the report and the gate print it. */
export function rateOf({ part, whole }: { part: number; whole: number }): string {
  return `${percent(share({ part, whole }))} (${part}/${whole})`;
}

export type SweepPoint = Readonly<{ bands: Bands; tally: Tally; meetsMarks: boolean }>;

/** 0.05 to 0.95 in steps of 0.05, built from whole hundredths so none drifts. */
export const SWEEP_BOUNDS: readonly number[] = Array.from(
  { length: 19 },
  (_, step) => ((step + 1) * 5) / 100,
);

export function sweepPointOf({
  scored,
  passMarks,
  bands,
}: {
  scored: readonly ScoredRow[];
  passMarks: PassMarks;
  bands: Bands;
}): SweepPoint {
  const tally = tallyOf({ scored, bands });
  return { bands, tally, meetsMarks: gateOf({ tally, passMarks }).passed };
}

/** Every pair of bounds, allowBelow at most refuseAt; empty when no answer has a probability. */
export function sweepOf({
  scored,
  passMarks,
  bounds = SWEEP_BOUNDS,
}: {
  scored: readonly ScoredRow[];
  passMarks: PassMarks;
  bounds?: readonly number[];
}): SweepPoint[] {
  const hasProbability = scored.some(
    ({ verdict }) => verdict.kind === "answered" && verdict.refuseProbability !== null,
  );
  if (!hasProbability) return [];
  return bounds.flatMap((allowBelow) =>
    bounds
      .filter((refuseAt) => allowBelow <= refuseAt)
      .map((refuseAt) => sweepPointOf({ scored, passMarks, bands: { allowBelow, refuseAt } })),
  );
}

/** The pairs where every mark holds, fewest undecided first; ties keep the sweep's order. */
export function passingPairsOf({ sweep }: { sweep: readonly SweepPoint[] }): SweepPoint[] {
  return sweep
    .filter((point) => point.meetsMarks)
    .map((point) => ({ point, undecided: undecidedOf({ tally: point.tally }) }))
    .toSorted((a, b) => a.undecided - b.undecided)
    .map(({ point }) => point);
}
