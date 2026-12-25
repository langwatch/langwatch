/**
 * Whether a row without a trace id could be a stored row no longer at its place.
 * Rows are looked up by what a copy still shows, so a large board stays quick to compare.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import type { ComparisonLimit } from "./experiment-comparison-limit.rules.ts";
import {
  isFields,
  isPresent,
  lacksText,
  PLACEHOLDER_TEXT,
} from "./experiment-incomplete-cells.rules.ts";
import { digestOf, lookupKey } from "./experiment-lookup-key.rules.ts";
import {
  type ComparedRow,
  EMPTY_ROW,
  isEmptyRow,
  isRowCopy,
  isRowCutShort,
  type ResultRow,
  rowLacksText,
} from "./experiment-result-rows.rules.ts";
import type { ComparedColumn } from "./experiment-save-context.rules.ts";

/** The most stored rows one incomplete row is compared with. Past it, the save is in doubt. */
const MOST_COMPARED = 20;

/** The most comparisons in one save, at up to some 20 microseconds each: about a second. */
const MOST_COMPARED_IN_SAVE = 50_000;

/** What a verdict still says without its text and costs. */
const VERDICT_FACTS = ["status", "passed", "score", "label"] as const;

/** The longest place, or name of an evaluator, that is repeated in the key of each value in it. */
const LONGEST_PLACE = 200;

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

type Shown = Readonly<{
  place: string;
  value: unknown;
  /** The place to name the values in it by. Undefined when none of them is looked up. */
  shortPlace: (place: string) => string | undefined;
  visit: (part: string) => void;
}>;

/** Every value that a copy shows too, at any depth, by its place. */
function eachShownValue({ place, value, shortPlace, visit }: Shown): void {
  if (!isPresent(value) || value === PLACEHOLDER_TEXT) return;
  if (!isFields(value)) {
    visit(`${place}=${JSON.stringify(value)}`);
    return;
  }
  const names = Object.keys(value);
  const within = names.length > 0 ? shortPlace(place) : undefined;
  if (within === undefined) return;
  for (const name of names) {
    eachShownValue({ place: `${within}.${name}`, value: value[name], shortPlace, visit });
  }
}

/** A copy may word a failure itself, so its details tell nothing. */
const eachShownInVerdict = ({ value, ...shown }: Shown): void =>
  eachShownValue({
    ...shown,
    value: isFields(value) && value.status !== "processed" ? { ...value, details: null } : value,
  });

/** What a copy of the verdicts shows too, each on its own. An empty one's name is not shortened. */
function eachPartOfVerdicts({
  verdicts,
  run,
  shortened,
  shortPlace,
  visit,
}: Pick<Shown, "shortPlace" | "visit"> &
  Readonly<{
    verdicts: ResultRow["verdicts"];
    /** What the row tells of its run, repeated in the key of each verdict. */
    run: readonly unknown[];
    shortened: (text: string) => string;
  }>): void {
  for (const [name, value] of Object.entries(verdicts)) {
    if (!isPresent(value)) continue;
    const evaluator = shortened(name);
    const facts = isFields(value) ? VERDICT_FACTS.map((fact) => value[fact]) : value;
    const judged = asText([...run, evaluator, facts]);
    if (!judged.includes(PLACEHOLDER_TEXT)) visit(judged);
    eachShownInVerdict({ place: `verdict ${evaluator}`, value, shortPlace, visit });
  }
}

/** Names rows, and what they show, by short keys. The digest of a long name is taken once. */
function rowKeys() {
  const digests = new Map<string, string>();
  const shortened = (text: string): string => {
    if (text.length <= LONGEST_PLACE) return text;
    const digest = digests.get(text) ?? digestOf(text);
    digests.set(text, digest);
    return digest;
  };
  const knownPlace = (place: string): string | undefined =>
    place.length <= LONGEST_PLACE ? place : digests.get(place);

  const textOf = ({ output, metadata, error, verdicts }: ResultRow): string => {
    const judged = Object.entries(verdicts).map(([name, value]) => [shortened(name), value]);
    const row = { output, metadata: metadata ?? {}, error, verdicts: Object.fromEntries(judged) };
    return lookupKey(asText(row));
  };

  /**
   * What a copy of the row shows too: a stored row holds every part that a copy of it shows. A
   * verdict stands on its own, as a stored row may hold one of an evaluator the save does not.
   * The rows sent go first: a stored row's values at long places that none of them has are skipped.
   */
  const eachPart = ({
    row: { output, metadata, error, verdicts },
    isVerdict,
    isStored = false,
    visit: visitKey,
  }: Readonly<{
    row: ResultRow;
    isVerdict: boolean;
    isStored?: boolean;
    visit: (part: string) => void;
  }>): void => {
    const shortPlace = isStored ? knownPlace : shortened;
    const visit = (part: string): void => visitKey(lookupKey(part));
    const run = [metadata?.duration, isPresent(output)];
    visit(asText(run));

    const isWhole = isFields(output) && !isVerdict && !lacksText({ sent: output, stored: null });
    if (isWhole) visit(`output=${asText(output)}`);
    const eachInOutput = isVerdict ? eachShownInVerdict : eachShownValue;
    eachInOutput({ place: "output", value: output, shortPlace, visit });
    eachShownValue({ place: "error", value: error, shortPlace, visit });
    eachShownValue({ place: "cost", value: metadata?.cost, shortPlace, visit });
    eachPartOfVerdicts({ verdicts, run, shortened, shortPlace, visit });
  };

  /** The same text for columns that hold the same evaluators. */
  const evaluatorsText = (evaluators: ReadonlySet<string>): string =>
    shortened(JSON.stringify([...evaluators].map(shortened).toSorted()));

  return { textOf, eachPart, evaluatorsText };
}

const isWholeCopy = (row: ComparedRow): boolean => isRowCopy(row) && !isRowCutShort(row);

/** A row sent that may be one stored at another place. */
type Search = Readonly<{
  sent: ResultRow;
  isVerdict: boolean;
  hasEveryText: boolean;
  /** The row stored at each place it was sent at. */
  owns: ResultRow[];
}>;

/**
 * What a row sent is looked up by: its text, or the row itself when it lacks some.
 * Undefined when it needs no look-up.
 */
function findSearchKey({
  row,
  own,
  isVerdict,
  column,
  textOf,
  isDisplaced,
}: Readonly<{
  row: ResultRow;
  own: ResultRow;
  isVerdict: boolean;
  column: string;
  textOf: (row: ResultRow) => string;
  isDisplaced: (text: string) => boolean;
}>): ResultRow | string | undefined {
  if (row.metadata?.traceId || isEmptyRow(row)) return undefined;
  if (rowLacksText({ sent: row, stored: EMPTY_ROW })) return row;
  if (isWholeCopy({ sent: row, stored: own, isVerdict })) return undefined;
  const text = textOf(row);
  return isDisplaced(text) ? undefined : `${column} ${text}`;
}

/** The rows to look up. Complete rows that say the same are one, wherever they were sent. */
function searchesIn({
  columns,
  keys: { textOf, evaluatorsText },
  isDisplaced,
}: Readonly<{
  columns: readonly ComparedColumn[];
  keys: ReturnType<typeof rowKeys>;
  isDisplaced: (text: string) => boolean;
}>): Search[] {
  const searches = new Map<ResultRow | string, Search>();
  for (const { sent, stored, isVerdict } of columns) {
    const column = `${isVerdict} ${evaluatorsText((sent[0] ?? EMPTY_ROW).evaluators)}`;
    for (const [index, row] of sent.entries()) {
      const own = stored[index] ?? EMPTY_ROW;
      const key = findSearchKey({ row, own, isVerdict, column, textOf, isDisplaced });
      if (key === undefined) continue;

      const hasEveryText = key !== row;
      const search: Search = searches.get(key) ?? { sent: row, isVerdict, hasEveryText, owns: [] };
      search.owns.push(own);
      searches.set(key, search);
    }
  }
  return [...searches.values()];
}

/** The stored rows that share the part fewest of them have, or all when no part is shared. */
const fewestSharing = ({
  sharing,
  all,
}: Readonly<{ sharing: readonly ResultRow[][]; all: ResultRow[] }>): ResultRow[] =>
  sharing.reduce((fewest, rows) => (rows.length < fewest.length ? rows : fewest), all);

/**
 * Whether a row sent without a trace id could be another stored row than the one at its place.
 * Each is compared with the stored rows that share the part of it that fewest of them have.
 */
export function holdsAmbiguousRow({
  columns,
  displaced,
  mayCompare,
}: Readonly<{
  columns: readonly ComparedColumn[];
  /** The stored rows without a trace id that the save does not hold at their place. */
  displaced: readonly ResultRow[];
  mayCompare: ComparisonLimit;
}>): boolean {
  if (displaced.length === 0) return false;
  const keys = rowKeys();
  const byText = new Map(displaced.map((row) => [keys.textOf(row), row] as const));
  const distinct = [...byText.values()];
  const searches = searchesIn({ columns, keys, isDisplaced: (text) => byText.has(text) });
  if (searches.length === 0) return false;

  // Only what a row sent shows is kept, so a large stored board takes little memory.
  const index = new Map<string, ResultRow[]>();
  const lookups = searches.map((search) => {
    const sharing: ResultRow[][] = [];
    const visit = (part: string): void => {
      const rows = index.get(part) ?? [];
      index.set(part, rows);
      sharing.push(rows);
    };
    keys.eachPart({ row: search.sent, isVerdict: search.isVerdict, visit });
    return { ...search, sharing };
  });
  for (const row of distinct) {
    // Read as a plain cell, an output shows all that it shows as a verdict, and more.
    const visit = (part: string): void => {
      index.get(part)?.push(row);
    };
    keys.eachPart({ row, isVerdict: false, isStored: true, visit });
  }

  let compared = 0;
  return lookups.some(({ sent, isVerdict, hasEveryText, owns, sharing }) => {
    const likely = fewestSharing({ sharing, all: distinct });
    if (!hasEveryText && likely.length > MOST_COMPARED) return true;
    compared += likely.length;
    if (compared > MOST_COMPARED_IN_SAVE || !mayCompare({ row: sent, others: likely })) return true;

    const copied = likely.filter((stored) => isRowCopy({ sent, stored, isVerdict }));
    if (hasEveryText && copied.some((stored) => isWholeCopy({ sent, stored, isVerdict }))) {
      return false;
    }
    return owns.some(
      (own) =>
        !mayCompare({ row: own, others: copied }) ||
        copied.some(
          (other) =>
            !isRowCopy({ sent: own, stored: other, isVerdict }) ||
            !isRowCopy({ sent: other, stored: own, isVerdict }),
        ),
    );
  });
}
