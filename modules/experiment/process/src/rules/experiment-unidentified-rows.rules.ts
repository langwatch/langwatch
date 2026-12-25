/**
 * Whether an incomplete row without a trace id could be a stored row no longer at its place.
 * Rows are looked up by what a copy still shows, so a large board stays quick to compare.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import {
  isFields,
  isPresent,
  lacksText,
  PLACEHOLDER_TEXT,
} from "./experiment-incomplete-cells.rules.ts";
import {
  EMPTY_ROW,
  isEmptyRow,
  isRowCopy,
  isRowCutShort,
  type ResultRow,
  rowLacksText,
} from "./experiment-result-rows.rules.ts";

/** The most stored rows one sent row is compared with. Past it, the save is in doubt. */
const MOST_COMPARED = 20;

/** The most comparisons in one save, at up to some 20 microseconds each: about a second. */
const MOST_COMPARED_IN_SAVE = 50_000;

/** The stored rows without a trace id that a save does not hold at their place. */
export type DisplacedRows = Readonly<{
  isEmpty: boolean;
  /** Whether one of them is exactly the row sent. */
  holds: (row: ResultRow) => boolean;
  /** Those that a row sent is a copy of, complete or not. Undefined when too many could be. */
  copiedBy: (
    copy: Readonly<{ sent: ResultRow; isVerdict: boolean }>,
  ) => readonly ResultRow[] | undefined;
}>;

/** What a verdict still says without its text and costs. */
const VERDICT_FACTS = ["status", "passed", "score", "label"] as const;

/** The same text for values that differ only in the order of their fields, or in empty ones. */
const asText = (value: unknown): string =>
  JSON.stringify(value, (_name, held: unknown) =>
    isFields(held) && !Array.isArray(held)
      ? Object.fromEntries(
          Object.entries(held)
            .filter(([, field]) => isPresent(field))
            .toSorted(([one], [other]) => (one < other ? -1 : 1)),
        )
      : held,
  );

const rowText = (row: ResultRow): string => asText({ ...row, metadata: row.metadata ?? {} });

/** Every value that a copy shows too, at any depth, by its place. */
function shownValues({ place, value }: { place: string; value: unknown }): string[] {
  if (!isPresent(value) || value === PLACEHOLDER_TEXT) return [];
  if (!isFields(value)) return [`${place}=${JSON.stringify(value)}`];
  return Object.entries(value).flatMap(([name, held]) =>
    shownValues({ place: `${place}.${name}`, value: held }),
  );
}

/** A copy may word a failure itself, so its details tell nothing. */
const shownInVerdict = ({ place, value }: { place: string; value: unknown }): string[] =>
  shownValues({
    place,
    value: isFields(value) && value.status !== "processed" ? { ...value, details: null } : value,
  });

/**
 * What a copy of the row shows too: a stored row holds every part that a copy of it shows. A
 * verdict stands on its own, as a stored row may hold one of an evaluator the save does not.
 */
function shownParts({ row, isVerdict }: { row: ResultRow; isVerdict: boolean }): string[] {
  const { output, metadata, error, verdicts } = row;
  const run = [metadata?.duration, isPresent(output)];
  const judged = Object.entries(verdicts).filter(([, value]) => isPresent(value));
  const facts = [
    asText(run),
    ...judged.map(([evaluator, value]) =>
      asText([
        ...run,
        evaluator,
        isFields(value) ? VERDICT_FACTS.map((fact) => value[fact]) : value,
      ]),
    ),
  ];
  const isWhole = isFields(output) && !isVerdict && !lacksText({ sent: output, stored: null });
  const shownInOutput = isVerdict ? shownInVerdict : shownValues;
  return [
    ...facts.filter((fact) => !fact.includes(PLACEHOLDER_TEXT)),
    ...(isWhole ? [`output=${asText(output)}`] : []),
    ...shownInOutput({ place: "output", value: output }),
    ...shownValues({ place: "error", value: error }),
    ...shownValues({ place: "cost", value: metadata?.cost }),
    ...judged.flatMap(([evaluator, value]) =>
      shownInVerdict({ place: `verdict ${evaluator}`, value }),
    ),
  ];
}

/** A lookup over the rows without a trace id, by the part of a sent row that fewest share. */
export function displacedRows(rows: readonly ResultRow[]): DisplacedRows {
  const byText = new Map(
    rows.filter((row) => !row.metadata?.traceId).map((row) => [rowText(row), row] as const),
  );
  const distinct = [...byText.values()];
  const index = new Map<string, ResultRow[]>();
  for (const row of distinct) {
    // Read as a plain cell, an output shows all that it shows as a verdict, and more.
    for (const part of shownParts({ row, isVerdict: false })) {
      const sharing = index.get(part);
      if (sharing) sharing.push(row);
      else index.set(part, [row]);
    }
  }
  let compared = 0;

  return {
    isEmpty: distinct.length === 0,
    holds: (row) => byText.has(rowText(row)),
    copiedBy: ({ sent, isVerdict }) => {
      const likely = shownParts({ row: sent, isVerdict })
        .map((part) => index.get(part) ?? [])
        .reduce((fewest, sharing) => (sharing.length < fewest.length ? sharing : fewest), distinct);
      if (likely.length > MOST_COMPARED) return undefined;
      compared += likely.length;
      if (compared > MOST_COMPARED_IN_SAVE) return undefined;
      return likely.filter((stored) => isRowCopy({ sent, stored, isVerdict }));
    },
  };
}

/** Whether an incomplete row could be another stored row than the one at its place. */
export function holdsAmbiguousRow({
  sent,
  stored,
  isVerdict,
  displaced,
}: Readonly<{
  sent: readonly ResultRow[];
  stored: readonly ResultRow[];
  isVerdict: boolean;
  displaced: DisplacedRows;
}>): boolean {
  if (displaced.isEmpty) return false;
  return sent.some((row, index) => {
    if (row.metadata?.traceId || isEmptyRow(row)) return false;

    const own = stored[index] ?? EMPTY_ROW;
    const hasEveryText = !rowLacksText({ sent: row, stored: EMPTY_ROW });
    const isWholeCopy = (held: ResultRow): boolean =>
      isRowCopy({ sent: row, stored: held, isVerdict }) &&
      !isRowCutShort({ sent: row, stored: held, isVerdict });
    if (hasEveryText && (isWholeCopy(own) || displaced.holds(row))) return false;

    const others = displaced.copiedBy({ sent: row, isVerdict });
    if (!others) return true;
    if (hasEveryText && others.some(isWholeCopy)) return false;
    return others.some(
      (other) =>
        !isRowCopy({ sent: own, stored: other, isVerdict }) ||
        !isRowCopy({ sent: other, stored: own, isVerdict }),
    );
  });
}
