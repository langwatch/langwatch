/**
 * Whether an incomplete row without a trace id could be a stored row no longer at its place.
 * Rows are looked up by what a copy still shows, so a large board stays quick to compare.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import { isFields, isPresent, PLACEHOLDER_TEXT } from "./experiment-incomplete-cells.rules.ts";
import {
  EMPTY_ROW,
  isEmptyRow,
  isRowCopy,
  isRowCutShort,
  type ResultRow,
  rowHoldsPlaceholder,
} from "./experiment-result-rows.rules.ts";

/** Finds the rows that a row sent is a copy of, complete or not. */
export type CopiedRows = (
  copy: Readonly<{ sent: ResultRow; isVerdict: boolean }>,
) => readonly ResultRow[];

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

/** The fields that a copy of a value shows too, each by its name and, unless left out, its text. */
function shownFields({
  name,
  value,
  isVerdict,
}: {
  name: string;
  value: unknown;
  isVerdict: boolean;
}): string[] {
  if (!isPresent(value) || value === PLACEHOLDER_TEXT) return [];
  if (!isFields(value) || Array.isArray(value)) {
    const text = asText(value);
    return text.includes(PLACEHOLDER_TEXT) ? [] : [`${name}=${text}`];
  }

  // A copy may word a failure itself and leave its traceback empty.
  const isWorded = isVerdict && value.status !== "processed";
  return Object.entries(value).flatMap(([field, held]) => {
    const mayDiffer = (isVerdict && field === "traceback") || (isWorded && field === "details");
    if (mayDiffer || !isPresent(held)) return [];
    const place = `${name}.${field}`;
    const text = asText(held);
    return text.includes(PLACEHOLDER_TEXT) ? [place] : [place, `${place}=${text}`];
  });
}

/** What a copy of the row shows too. Two rows that differ in any of it are no copies. */
function shownParts({
  row,
  evaluators,
  isVerdict,
}: {
  row: ResultRow;
  evaluators: readonly string[];
  isVerdict: boolean;
}): string[] {
  const { output, metadata, error, verdicts } = row;
  const judged = evaluators.map((evaluator) => verdicts[evaluator]);
  const facts = asText([
    metadata?.duration,
    isPresent(output),
    ...judged.map((value) => (isFields(value) ? VERDICT_FACTS.map((fact) => value[fact]) : value)),
  ]);
  return [
    ...(facts.includes(PLACEHOLDER_TEXT) ? [] : [facts]),
    ...shownFields({ name: "output", value: output, isVerdict }),
    ...shownFields({ name: "error", value: error, isVerdict: false }),
    ...evaluators.flatMap((evaluator) =>
      shownFields({ name: `verdict ${evaluator}`, value: verdicts[evaluator], isVerdict: true }),
    ),
  ];
}

/** A lookup over the rows without a trace id, by the part of a sent row that fewest of them share. */
export function rowsCopiedBy(rows: readonly ResultRow[]): CopiedRows {
  const distinct = [
    ...new Map(
      rows.filter((row) => !row.metadata?.traceId).map((row) => [JSON.stringify(row), row]),
    ).values(),
  ];
  const indexes = new Map<string, ReadonlyMap<string, readonly ResultRow[]>>();
  const indexFor = (
    column: Readonly<{ evaluators: readonly string[]; isVerdict: boolean }>,
  ): ReadonlyMap<string, readonly ResultRow[]> => {
    const key = JSON.stringify(column);
    const known = indexes.get(key);
    if (known) return known;
    const index = new Map<string, ResultRow[]>();
    for (const row of distinct) {
      for (const part of shownParts({ row, ...column })) {
        const sharing = index.get(part);
        if (sharing) sharing.push(row);
        else index.set(part, [row]);
      }
    }
    indexes.set(key, index);
    return index;
  };

  return ({ sent, isVerdict }) => {
    if (distinct.length === 0) return [];
    const column = { evaluators: Object.keys(sent.verdicts), isVerdict };
    const index = indexFor(column);
    const likely = shownParts({ row: sent, ...column })
      .map((part) => index.get(part) ?? [])
      .reduce((fewest, sharing) => (sharing.length < fewest.length ? sharing : fewest), distinct);
    return likely.filter((stored) => isRowCopy({ sent, stored, isVerdict }));
  };
}

/** Whether an incomplete row could be another stored row than the one at its place. */
export function holdsAmbiguousRow({
  sent,
  stored,
  isVerdict,
  copiedBy,
}: Readonly<{
  sent: readonly ResultRow[];
  stored: readonly ResultRow[];
  isVerdict: boolean;
  copiedBy: CopiedRows;
}>): boolean {
  return sent.some((row, index) => {
    if (row.metadata?.traceId || isEmptyRow(row)) return false;
    const others = copiedBy({ sent: row, isVerdict });
    if (others.length === 0) return false;

    const own = stored[index] ?? EMPTY_ROW;
    const isWhole =
      !rowHoldsPlaceholder({ row, isVerdict }) &&
      [own, ...others].some(
        (held) =>
          isRowCopy({ sent: row, stored: held, isVerdict }) &&
          !isRowCutShort({ sent: row, stored: held, isVerdict }),
      );
    if (isWhole) return false;
    return others.some(
      (other) =>
        !isRowCopy({ sent: own, stored: other, isVerdict }) ||
        !isRowCopy({ sent: other, stored: own, isVerdict }),
    );
  });
}
