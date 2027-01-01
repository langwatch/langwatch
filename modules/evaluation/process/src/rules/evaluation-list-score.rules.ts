/**
 * The score of a list of verdicts, by the formulas RAGAS 0.4.3 uses, its small constants included:
 * a perfect average precision is 0.9999999999 there, and stays so here.
 * @see modules/evaluator/specs/ragas-judges.feature
 */

const AVERAGE_PRECISION_EPSILON = 1e-10;
const CLAIMS_EPSILON = 1e-8;
const BREVITY_EPSILON = 1e-10;

const passed = (verdicts: readonly boolean[]) => verdicts.filter(Boolean).length;

/** The items that pass over all items; an empty list has no share, so callers skip it first. */
export function shareOf(verdicts: readonly boolean[]): number {
  return passed(verdicts) / verdicts.length;
}

/** How early the passing items come: the precision at each passing rank, averaged. */
export function averagePrecisionOf(verdicts: readonly boolean[]): number {
  let hits = 0;
  let sum = 0;
  for (const [index, isHit] of verdicts.entries()) {
    if (!isHit) continue;
    hits += 1;
    sum += hits / (index + 1);
  }
  return sum / (hits + AVERAGE_PRECISION_EPSILON);
}

/** Two decimals, a tie going to the even digit, as numpy rounds. */
function roundedToCents(value: number): number {
  const scaled = value * 100;
  const floor = Math.floor(scaled);
  const isTie = scaled - floor === 0.5;
  const whole = isTie ? floor + (floor % 2) : Math.round(scaled);
  return whole / 100;
}

function f1Of({ tp, fp, fn }: { tp: number; fp: number; fn: number }): number {
  if (tp === 0) return 0;
  const precision = tp / (tp + fp);
  const recall = tp / (tp + fn);
  return (2 * (precision * recall)) / (precision + recall);
}

/**
 * How two texts agree, over the claims of each: `output` holds whether each claim of the output
 * is supported by the expected one, `expected` the other way round. Recall counts its hits over
 * the output's claims too, as RAGAS does.
 */
export function claimsScoreOf({
  formula,
  output,
  expected,
}: {
  formula: "precision" | "recall" | "f1";
  output: readonly boolean[];
  expected: readonly boolean[];
}): number {
  const tp = passed(output);
  const fp = output.length - tp;
  const fn = expected.length - passed(expected);
  if (formula === "f1") return roundedToCents(f1Of({ tp, fp, fn }));
  return roundedToCents(tp / (tp + (formula === "precision" ? fp : fn) + CLAIMS_EPSILON));
}

/** Half for the questions the summary answers, half for how much shorter it is than its source. */
export function coverageAndBrevityOf({
  verdicts,
  summary,
  source,
}: {
  verdicts: readonly boolean[];
  summary: string;
  source: string;
}): { score: number; coverage: number; brevity: number } {
  const summaryLength = Array.from(summary).length;
  const sourceLength = Array.from(source).length;
  const coverage = shareOf(verdicts);
  const brevity = 1 - Math.min(summaryLength, sourceLength) / (sourceLength + BREVITY_EPSILON);
  return { score: coverage * 0.5 + brevity * 0.5, coverage, brevity };
}
