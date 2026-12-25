/**
 * The stored rows that a row sent with all of its texts could be a copy of. Such a copy may lack
 * costs and explanations only, so it is looked up by everything else it holds, taken together.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import {
  type CountValues,
  isFields,
  isPresent,
  lacksText,
  LEFT_OUT_OF_VERDICTS,
} from "./experiment-incomplete-cells.rules.ts";
import { asText, lookupKey } from "./experiment-lookup-key.rules.ts";
import type { ResultRow } from "./experiment-result-rows.rules.ts";

/** What a copy may lack, or hold emptied. */
const MAY_LACK: ReadonlySet<string> = new Set([...LEFT_OUT_OF_VERDICTS, "traceback"]);

/** A copy may word a coded failure itself, so the details tell nothing beside one. */
const MAY_DIFFER_WHEN_CODED: ReadonlySet<string> = new Set([...MAY_LACK, "details"]);

type Named = readonly [name: string, value: unknown];
type Rows = readonly ResultRow[];

/** A row sent, and what its column holds. */
type CompleteRow = Readonly<{
  sent: ResultRow;
  isVerdict: boolean;
  /** The same text for columns of one kind that hold the same evaluators. */
  column: string;
}>;

const isCoded = ({ output, verdicts }: ResultRow): boolean =>
  [output, ...verdicts.values()].some((value) => isFields(value) && isPresent(value.domainError));

/** Whether a value has to be the same in the row it is a copy of. */
const isTelling = (value: unknown): boolean =>
  isPresent(value) &&
  !(Array.isArray(value) && value.length === 0) &&
  !lacksText({ sent: value, stored: null });

/** The place of each value held that a copy of the row could lack. */
const placesHeld = (cells: readonly Named[]): (readonly [cell: string, field: string])[] =>
  cells.flatMap(([cell, value]) =>
    isFields(value)
      ? [...MAY_LACK]
          .filter((field) => isTelling(value[field]))
          .map((field) => [cell, field] as const)
      : [],
  );

/** What cells hold at each of these places. */
const valuesAt = ({
  cells,
  places,
}: Readonly<{ cells: readonly Named[]; places: ReturnType<typeof placesHeld> }>): unknown[] => {
  const byName = new Map(cells);
  return places.map(([cell, field]) => {
    const value = byName.get(cell);
    return isFields(value) ? value[field] : null;
  });
};

/** One way to read rows. Those that read alike are found together. */
type Reading = Readonly<{
  way: string;
  read: (row: ResultRow) => unknown;
  /** The names of fields that are not read. */
  leftOut?: ReadonlySet<string>;
  isIncluded?: (row: ResultRow) => boolean;
}>;

/** Finds, among rows, those that read like the one sent. They are grouped once for each way. */
function groupedRows({ count }: Readonly<{ count: CountValues }>) {
  const groups = new Map<Rows, Map<string, Map<string, ResultRow[]>>>();

  return ({
    rows,
    sent,
    way,
    read,
    leftOut,
    isIncluded = () => true,
  }: Reading & Readonly<{ rows: Rows; sent: ResultRow }>): Rows => {
    const textOf = (row: ResultRow, counted?: CountValues): string =>
      lookupKey(asText({ value: read(row), leftOut, count: counted }));
    const byWay = groups.get(rows) ?? new Map<string, Map<string, ResultRow[]>>();
    groups.set(rows, byWay);
    let byText = byWay.get(way);
    if (!byText) {
      // The first way reads each row once, which is reading the board once. Any other is counted.
      const counted = byWay.size > 0 ? count : undefined;
      counted?.(rows.length);
      byText = new Map<string, ResultRow[]>();
      byWay.set(way, byText);
      for (const row of rows.filter(isIncluded)) {
        const text = textOf(row, counted);
        const alike = byText.get(text) ?? [];
        alike.push(row);
        byText.set(text, alike);
      }
    }
    return byText.get(textOf(sent)) ?? [];
  };
}

/** Finds the stored rows that have the same output, error and duration. */
function answerLookup({
  stored,
  count,
  outputKeyOf,
}: Readonly<{
  stored: Rows;
  count: CountValues;
  outputKeyOf: (row: ResultRow) => string;
}>): (row: CompleteRow) => Rows {
  const rowsReadLike = groupedRows({ count });
  // A list of its own, as reading each output once more as a verdict is not counted either.
  const readAsVerdicts = [...stored];
  return ({ sent, isVerdict }) =>
    rowsReadLike({
      rows: isVerdict ? readAsVerdicts : stored,
      sent,
      way: "answer",
      read: (row) => [row.metadata?.duration, row.error, isVerdict ? row.output : outputKeyOf(row)],
      leftOut: MAY_DIFFER_WHEN_CODED,
    });
}

/** Finds, among rows of one answer, those that hold each verdict, cost and explanation sent. */
function verdictLookup({
  count,
  shortened,
}: Readonly<{ count: CountValues; shortened: (text: string) => string }>) {
  const rowsReadLike = groupedRows({ count });

  return ({ sent, isVerdict, column, rows }: CompleteRow & Readonly<{ rows: Rows }>): Rows => {
    // A verdict of an evaluator that the column no longer has is no part of the comparison.
    const judgedIn = ({ output, verdicts }: ResultRow): Named[] => [
      ["output", isVerdict ? output : null],
      ...[...verdicts]
        .filter(([name, value]) => isPresent(value) && sent.evaluators.has(name))
        .map(([name, value]) => [`verdict ${shortened(name)}`, value] as const)
        .toSorted(([one], [other]) => (one < other ? -1 : 1)),
    ];
    const cellsIn = (row: ResultRow): Named[] => [["metadata", row.metadata], ...judgedIn(row)];

    return [false, true].flatMap((isAmongCoded) => {
      const leftOut = isAmongCoded ? MAY_DIFFER_WHEN_CODED : MAY_LACK;
      const judged = rowsReadLike({
        rows,
        sent,
        way: `${isAmongCoded} ${column}`,
        read: judgedIn,
        leftOut,
        isIncluded: (row) => isCoded(row) === isAmongCoded,
      });
      if (judged.length === 0) return [];

      const places = placesHeld(cellsIn(sent));
      const way = lookupKey(JSON.stringify(places));
      const read = (row: ResultRow) => valuesAt({ cells: cellsIn(row), places });
      return rowsReadLike({ rows: judged, sent, way, read, leftOut });
    });
  };
}

/** A complete row that may be one stored elsewhere. */
type CompleteSearch = Readonly<{
  /** The same for rows that say the same. */
  key: ResultRow | string;
  /** The stored rows that hold all that it does. They may hold more. */
  findLikely: () => Rows;
}>;

/** Finds what to compare a complete row with. Undefined when it is stored whole, or not at all. */
export function completeRowLookup({
  stored,
  count,
  textOf,
  outputKeyOf,
  shortened,
}: Readonly<{
  /** The stored rows without a trace id that the save does not hold at their place. */
  stored: Rows;
  count: CountValues;
  textOf: (row: ResultRow) => string;
  outputKeyOf: (row: ResultRow) => string;
  shortened: (text: string) => string;
}>): (row: CompleteRow) => CompleteSearch | undefined {
  const withAnswerOf = answerLookup({ stored, count, outputKeyOf });
  const withVerdictsOf = verdictLookup({ count, shortened });
  const met = new Set<Rows>();
  const distinctRows = new Map<Rows, Readonly<{ texts: ReadonlySet<string>; rows: Rows }>>();
  const distinctIn = (rows: Rows) => {
    const known = distinctRows.get(rows);
    if (known) return known;
    const byText = new Map(rows.map((row) => [textOf(row), row] as const));
    const distinct = { texts: new Set(byText.keys()), rows: [...byText.values()] };
    distinctRows.set(rows, distinct);
    return distinct;
  };

  return (row) => {
    const answered = withAnswerOf(row);
    if (answered.length === 0) return undefined;
    // One row is compared sooner than its verdicts are read, but only once: it may be large.
    if (answered.length === 1 && !met.has(answered)) {
      met.add(answered);
      return { key: row.sent, findLikely: () => answered };
    }
    const text = textOf(row.sent);
    const { texts, rows } = distinctIn(answered);
    if (texts.has(text)) return undefined;
    return { key: `${row.column} ${text}`, findLikely: () => withVerdictsOf({ ...row, rows }) };
  };
}
