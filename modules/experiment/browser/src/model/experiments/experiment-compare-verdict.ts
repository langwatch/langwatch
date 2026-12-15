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
  if (unknown.length > 0) {
    return [
      `The dataset is not recorded for ${namesOf(unknown)}, so the same data cannot be confirmed.`,
    ];
  }
  const keys = new Set(columns.map((column) => column.dataset.key));
  if (keys.size === 1) return [];
  const names = [...new Set(columns.map((column) => column.dataset.name ?? "unnamed dataset"))];
  return [`They use different datasets: ${names.join(", ")}.`];
}

function sizeReasons(columns: CompareColumn[]): string[] {
  const unknown = columns.filter((column) => !column.cells);
  if (unknown.length > 0) return [`The item count is not recorded for ${namesOf(unknown)}.`];
  const counts = [...new Set(columns.map((column) => column.cells))];
  if (counts.length > 1) return [`They ran different item counts: ${counts.join(", ")}.`];
  if (counts[0]! < MIN_DECIDED_ITEMS_TO_CALL) {
    return [`Under ${MIN_DECIDED_ITEMS_TO_CALL} items is too few to call a winner.`];
  }
  return [];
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
 * Why these columns cannot be ranked against each other, in words; empty when they can. Applies to
 * every pass-rate row alike: it is about the runs, not about one scorer.
 */
export function blockersOf(columns: CompareColumn[]): string[] {
  if (columns.length < 2) return ["Pick at least two experiments that have a finished run."];
  const shape = shapeReasons(columns);
  return shape.length > 0 ? shape : [...datasetReasons(columns), ...sizeReasons(columns)];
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
