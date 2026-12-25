/**
 * Whether a row without a trace id could be a stored row no longer at its place.
 * Rows are looked up by what a copy still shows, so a large board stays quick to compare.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import { type ComparisonLimit, valuesInText } from "./experiment-comparison-limit.rules.ts";
import { completeRowLookup } from "./experiment-complete-rows.rules.ts";
import {
  type CountValues,
  isFields,
  isPresent,
  lacksText,
  PLACEHOLDER_TEXT,
} from "./experiment-incomplete-cells.rules.ts";
import { asText, digestOf, lookupKey } from "./experiment-lookup-key.rules.ts";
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

/** The most comparisons in one save, however small its rows. Large ones reach their own limit. */
const MOST_COMPARED_IN_SAVE = 50_000;

/** What a verdict still says without its text and costs. */
const VERDICT_FACTS = ["status", "passed", "score", "label"] as const;

/** The longest place, or name of an evaluator, that is repeated in the key of each value in it. */
const LONGEST_PLACE = 200;

/** The most names looked up in one list, or in one group of fields. */
const MOST_NAMES = 1000;

type Named = readonly [name: string, value: unknown];
const byName = ([one]: Named, [other]: Named): number => (one < other ? -1 : 1);

/** Which values of a row are looked up. */
type Look = Readonly<{
  /** The place to name the values in it by. Undefined when none of them is looked up. */
  shortPlace: (place: string) => string | undefined;
  namesIn: (value: Readonly<Record<string, unknown>>) => readonly string[];
}>;

type Shown = Look & Readonly<{ place: string; value: unknown; visit: (part: string) => void }>;

/** The values that a copy shows too, at any depth, by their place. */
function eachShownValue({ place, value, visit, ...look }: Shown): void {
  if (!isPresent(value) || value === PLACEHOLDER_TEXT) return;
  if (!isFields(value)) {
    visit(`${place}=${JSON.stringify(value)}`);
    return;
  }
  const names = look.namesIn(value);
  const within = names.length > 0 ? look.shortPlace(place) : undefined;
  if (within === undefined) return;
  for (const name of names) {
    eachShownValue({ place: `${within}.${name}`, value: value[name], visit, ...look });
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
  look,
  visit,
  count,
}: Pick<Shown, "visit"> &
  Readonly<{
    look: Look;
    count: CountValues;
    verdicts: ResultRow["verdicts"];
    /** What the row tells of its run, repeated in the key of each verdict. */
    run: readonly unknown[];
    shortened: (text: string) => string;
  }>): void {
  for (const [name, value] of verdicts) {
    if (!isPresent(value)) continue;
    const evaluator = shortened(name);
    const facts = isFields(value) ? VERDICT_FACTS.map((fact) => value[fact]) : value;
    const judged = asText({ value: [...run, evaluator, facts], count });
    if (!judged.includes(PLACEHOLDER_TEXT)) visit(judged);
    eachShownInVerdict({ place: `verdict ${evaluator}`, value, visit, ...look });
  }
}

/** Names rows, and what they show, by short keys. The digest of a long name is taken once. */
function rowKeys({ count }: Readonly<{ count: CountValues }>) {
  const digests = new Map<string, string>();
  const shortened = (text: string): string => {
    if (text.length <= LONGEST_PLACE) return text;
    const digest = digests.get(text) ?? digestOf(text);
    digests.set(text, digest);
    return digest;
  };
  const knownPlace = (place: string): string | undefined =>
    place.length <= LONGEST_PLACE ? place : digests.get(place);

  // An output is in the text of its row and is looked up whole too, so its key is made once.
  const outputKeys = new Map<ResultRow, string>();
  const outputKeyOf = (row: ResultRow): string => {
    const key = outputKeys.get(row) ?? lookupKey(asText({ value: row.output }));
    outputKeys.set(row, key);
    return key;
  };

  /** Not counted: it is made once for each row, which is reading the board once. */
  const textOf = (row: ResultRow): string => {
    const { metadata, error, verdicts } = row;
    const judged = [...verdicts]
      .filter(([, value]) => isPresent(value))
      .map(([name, value]) => [shortened(name), value] as const)
      .toSorted(byName);
    const output = outputKeyOf(row);
    return lookupKey(
      asText({ value: { output, metadata: metadata ?? {}, error, verdicts: judged } }),
    );
  };

  // Every stored row still shows each value looked up, wherever it is among its own names. Fewer
  // look-ups only leave a row sent with more stored rows to be compared with.
  const namesLookedUp = new Set<string>();
  const countedNames = (value: Readonly<Record<string, unknown>>): string[] => {
    const names = Object.keys(value);
    count(names.length);
    return names;
  };
  const lookAtSent: Look = {
    shortPlace: shortened,
    namesIn: (value) => {
      const names = countedNames(value).slice(0, MOST_NAMES);
      for (const name of names) namesLookedUp.add(name);
      return names;
    },
  };
  const lookAtStored: Look = {
    shortPlace: knownPlace,
    namesIn: (value) => countedNames(value).filter((name) => namesLookedUp.has(name)),
  };

  /**
   * What a copy of the row shows too: a stored row holds every part that a copy of it shows. A
   * verdict stands on its own, as a stored row may hold one of an evaluator the save does not.
   * The rows sent go first: a stored row's values that none of them looks up are skipped.
   */
  const eachPart = ({
    row,
    isVerdict,
    isStored = false,
    visit: visitKey,
  }: Readonly<{
    row: ResultRow;
    isVerdict: boolean;
    isStored?: boolean;
    visit: (part: string) => void;
  }>): void => {
    const { output, metadata, error, verdicts } = row;
    const look = isStored ? lookAtStored : lookAtSent;
    const visit = (part: string): void => {
      count(valuesInText(part));
      visitKey(lookupKey(part));
    };
    const run = [metadata?.duration, isPresent(output)];
    visit(asText({ value: run }));

    const isWhole =
      isFields(output) && !isVerdict && !lacksText({ sent: output, stored: null, count });
    if (isWhole) visit(`output=${outputKeyOf(row)}`);
    const eachInOutput = isVerdict ? eachShownInVerdict : eachShownValue;
    eachInOutput({ place: "output", value: output, visit, ...look });
    eachShownValue({ place: "error", value: error, visit, ...look });
    eachShownValue({ place: "cost", value: metadata?.cost, visit, ...look });
    eachPartOfVerdicts({ verdicts, run, shortened, look, visit, count });
  };

  /** The same text for columns that hold the same evaluators. */
  const evaluatorsText = (evaluators: ReadonlySet<string>): string =>
    shortened(JSON.stringify([...evaluators].map(shortened).toSorted()));

  return { textOf, eachPart, evaluatorsText, outputKeyOf, shortened };
}

const isWholeCopy = (row: ComparedRow): boolean => isRowCopy(row) && !isRowCutShort(row);

/** A row sent that may be one stored at another place. */
type Search = Readonly<{
  sent: ResultRow;
  isVerdict: boolean;
  /** The row stored at each place it was sent at. */
  owns: ResultRow[];
  /** Finds the stored rows it could be. Undefined for a row that lacks a text. */
  findLikely?: () => readonly ResultRow[];
}>;

/** The rows to look up. Complete rows that say the same are one, wherever they were sent. */
function searchesIn({
  columns,
  evaluatorsText,
  searchOf,
}: Readonly<{
  columns: readonly ComparedColumn[];
  evaluatorsText: (evaluators: ReadonlySet<string>) => string;
  searchOf: ReturnType<typeof completeRowLookup>;
}>): Search[] {
  const searches = new Map<ResultRow | string, Search>();
  for (const { sent, stored, isVerdict } of columns) {
    const column = `${isVerdict} ${evaluatorsText((sent[0] ?? EMPTY_ROW).evaluators)}`;
    for (const [index, row] of sent.entries()) {
      const own = stored[index] ?? EMPTY_ROW;
      if (row.metadata?.traceId || isEmptyRow(row)) continue;
      if (rowLacksText({ sent: row, stored: EMPTY_ROW })) {
        searches.set(row, { sent: row, isVerdict, owns: [own] });
        continue;
      }
      if (isWholeCopy({ sent: row, stored: own, isVerdict })) continue;
      const found = searchOf({ sent: row, isVerdict, column });
      if (!found) continue;

      const { key, findLikely } = found;
      const search: Search = searches.get(key) ?? { sent: row, isVerdict, owns: [], findLikely };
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

/** Whether a row sent is a copy of a likely row that says anything else than the one it is over. */
function isCopyOfAnother({
  search: { sent, isVerdict, owns, findLikely },
  likely,
  limit,
}: Readonly<{ search: Search; likely: readonly ResultRow[]; limit: ComparisonLimit }>): boolean {
  type Pair = Pick<ComparedRow, "sent" | "stored">;
  const counted = (pair: Pair): ComparedRow => ({
    ...pair,
    isVerdict,
    count: limit.counterFor(pair),
  });
  const isCopied = (pair: Pair): boolean => isRowCopy(counted(pair));

  const copied: ResultRow[] = [];
  for (const stored of likely) {
    if (limit.isPassed()) return true;
    const pair = counted({ sent, stored });
    if (!isRowCopy(pair)) continue;
    // Only a row with all of its texts can be a stored one that moved whole.
    if (findLikely && !isRowCutShort(pair)) return false;
    copied.push(stored);
  }
  if (limit.isPassed()) return true;
  return owns.some((own) =>
    copied.some(
      (other) =>
        limit.isPassed() ||
        !isCopied({ sent: own, stored: other }) ||
        !isCopied({ sent: other, stored: own }),
    ),
  );
}

/**
 * Whether a row sent without a trace id could be another stored row than the one at its place.
 * One with all of its texts is compared with the stored rows that hold all it does. Any other is
 * compared with those that share the part of it that fewest of them have.
 */
export function holdsAmbiguousRow({
  columns,
  displaced,
  limit,
}: Readonly<{
  columns: readonly ComparedColumn[];
  /** The stored rows without a trace id that the save does not hold at their place. */
  displaced: readonly ResultRow[];
  limit: ComparisonLimit;
}>): boolean {
  if (displaced.length === 0) return false;
  const keys = rowKeys({ count: limit.count });
  const searchOf = completeRowLookup({ stored: displaced, count: limit.count, ...keys });
  const searches = searchesIn({ columns, evaluatorsText: keys.evaluatorsText, searchOf });
  const isAnyCutShort = searches.some(
    (search) =>
      search.findLikely &&
      (limit.isPassed() || isCopyOfAnother({ search, likely: search.findLikely(), limit })),
  );
  if (isAnyCutShort) return true;
  const lackingText = searches.filter(({ findLikely }) => !findLikely);
  if (lackingText.length === 0) return false;

  const distinct = [...new Map(displaced.map((row) => [keys.textOf(row), row])).values()];
  // Only what a row sent shows is kept, so a large stored board takes little memory.
  const index = new Map<string, ResultRow[]>();
  const lookups: (Search & Readonly<{ sharing: ResultRow[][] }>)[] = [];
  for (const search of lackingText) {
    if (limit.isPassed()) return true;
    const sharing: ResultRow[][] = [];
    const visit = (part: string): void => {
      const rows = index.get(part) ?? [];
      index.set(part, rows);
      sharing.push(rows);
    };
    keys.eachPart({ row: search.sent, isVerdict: search.isVerdict, visit });
    lookups.push({ ...search, sharing });
  }
  for (const row of distinct) {
    if (limit.isPassed()) return true;
    // Read as a plain cell, an output shows all that it shows as a verdict, and more.
    const visit = (part: string): void => {
      index.get(part)?.push(row);
    };
    keys.eachPart({ row, isVerdict: false, isStored: true, visit });
  }

  let compared = 0;
  return lookups.some(({ sharing, ...search }) => {
    const likely = fewestSharing({ sharing, all: distinct });
    if (likely.length > MOST_COMPARED) return true;
    compared += likely.length;
    return compared > MOST_COMPARED_IN_SAVE || isCopyOfAnother({ search, likely, limit });
  });
}
