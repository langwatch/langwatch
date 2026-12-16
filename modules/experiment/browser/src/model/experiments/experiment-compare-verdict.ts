import { type CompareColumn, type CompareScore } from "./experiment-compare-column.ts";
import { gapIsNoise } from "./experiment-gap-noise.ts";
import { MIN_DECIDED_ITEMS_TO_CALL } from "./experiment-list-target-ranking.ts";

/** What a comparison may say about which experiment is best. */
export type CompareVerdict =
  | { status: "best"; bestIds: string[] }
  | { status: "tie" }
  | { status: "blocked"; reasons: string[] };

const namesOf = (columns: CompareColumn[]) => columns.map((column) => column.name).join(", ");

function datasetReasons(columns: CompareColumn[]): string[] {
  const unknown = columns.filter((column) => column.dataset.key === undefined);
  const known = columns.filter((column) => column.dataset.key !== undefined);
  const names = [...new Set(known.map((column) => column.dataset.name ?? "unnamed dataset"))];
  const differs = new Set(known.map((column) => column.dataset.key)).size > 1;
  return [
    ...(unknown.length > 0 ? [`Dataset not recorded for ${namesOf(unknown)}.`] : []),
    ...(differs ? [`Different datasets: ${names.join(", ")}.`] : []),
  ];
}

function sizeReasons(columns: CompareColumn[]): string[] {
  const unknown = columns.filter((column) => !column.cells);
  const counts = [...new Set(columns.flatMap((column) => (column.cells ? [column.cells] : [])))];
  return [
    ...(unknown.length > 0 ? [`Item count not recorded for ${namesOf(unknown)}.`] : []),
    ...(counts.length > 1 ? [`Different item counts: ${counts.join(", ")}.`] : []),
    ...(counts.length > 0 && Math.max(...counts) < MIN_DECIDED_ITEMS_TO_CALL
      ? [`Under ${MIN_DECIDED_ITEMS_TO_CALL} items is too few to call a winner.`]
      : []),
  ];
}

function shapeReasons(columns: CompareColumn[]): string[] {
  const pooled = columns.filter((column) => !column.plain);
  const partial = columns.filter((column) => column.plain && !column.complete);
  return [
    ...(pooled.length > 0
      ? [`${namesOf(pooled)}: more than one target or repeat, so the number is pooled.`]
      : []),
    ...(partial.length > 0 ? [`${namesOf(partial)} did not complete every cell.`] : []),
  ];
}

/**
 * Why these columns cannot be ranked against each other, one short line each, every reason
 * that applies; empty when they can. It holds for every pass-rate row: it is about the runs.
 */
export function blockersOf(columns: CompareColumn[]): string[] {
  if (columns.length < 2) return ["Pick at least two experiments that have a finished run."];
  return [...shapeReasons(columns), ...datasetReasons(columns), ...sizeReasons(columns)];
}

type Scored = { column: CompareColumn; rate: number; decided: number | undefined };

/** The scorer's own count of decided items is what a rate stands on: errors are not scores. */
function scoredReasons(scored: Scored[]): string[] {
  const uncounted = scored.filter((entry) => entry.decided === undefined);
  if (uncounted.length > 0) {
    return [
      `The scored items were not counted for ${namesOf(uncounted.map((entry) => entry.column))}.`,
    ];
  }
  const thin = scored.filter((entry) => entry.decided! < MIN_DECIDED_ITEMS_TO_CALL);
  return thin.map(
    (entry) =>
      `${entry.column.name} scored ${entry.decided} of ${entry.column.cells} items, under ${MIN_DECIDED_ITEMS_TO_CALL}.`,
  );
}

/**
 * The verdict on one pass-rate scorer. The run sizes are equal and checked above, and each scorer
 * has at least the minimum of scored items, so the gap test is the list's own: a leader is the top
 * rate and anything inside the noise of it; when every column is a leader nobody is called best.
 */
export function verdictOf({
  columns,
  scoreKey,
}: {
  columns: CompareColumn[];
  scoreKey: string;
}): CompareVerdict {
  const blockers = blockersOf(columns);
  if (blockers.length > 0) return { status: "blocked", reasons: blockers };
  const scored = columns.flatMap((column) => {
    const score: CompareScore | undefined = column.scores[scoreKey];
    return score?.metric.kind === "passRate"
      ? [{ column, rate: score.value, decided: score.decided }]
      : [];
  });
  if (scored.length !== columns.length) {
    return { status: "blocked", reasons: ["Not every experiment reports this scorer."] };
  }
  const reasons = scoredReasons(scored);
  if (reasons.length > 0) return { status: "blocked", reasons };
  const top = scored.reduce((best, entry) => (entry.rate > best.rate ? entry : best));
  const leaders = scored.filter(
    (entry) =>
      entry === top ||
      gapIsNoise({
        a: { rate: top.rate, items: top.decided! },
        b: { rate: entry.rate, items: entry.decided! },
      }),
  );
  return leaders.length === scored.length
    ? { status: "tie" }
    : { status: "best", bestIds: leaders.map((entry) => entry.column.id) };
}
