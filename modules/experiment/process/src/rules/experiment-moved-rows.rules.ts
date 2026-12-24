/**
 * Results are matched to rows by position, so deleting, inserting or reordering rows leaves an
 * incomplete row beside another row's stored results. This finds the stored row it is a copy of.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import {
  type ComparedColumn,
  copiesOfRow,
  isEmptyRow,
  type ResultRow,
  rowKey,
  rowWithoutText,
} from "./experiment-result-rows.rules.ts";

type StoredRow = Readonly<{ row: ResultRow; key: string }>;
/** The one stored row a copy can be of, or that it can be of several that differ. */
type Match = StoredRow | "several";
type KeyedColumn = ComparedColumn & Readonly<{ keys: string[]; displaced: string[] }>;
type IndexedColumn = KeyedColumn &
  Readonly<{ withText: Map<string, Match>; withoutText: Map<string, Match> }>;

export type MovedRows = Readonly<{
  /** The save holds a stored text, so its writer read texts and it holds no placeholders. */
  readsText: boolean;
  find: (place: Readonly<{ columnId: string; index: number }>) => Match | undefined;
}>;

function isCopy({
  key,
  row,
  mayHoldVerdicts,
}: {
  key: string;
  row: ResultRow | undefined;
  mayHoldVerdicts: boolean;
}): boolean {
  if (!row) return false;
  if (rowKey(row) === key) return true;
  const { withText, withoutText } = copiesOfRow({ row, mayHoldVerdicts });
  return [...withText, ...withoutText].some((copy) => rowKey(copy) === key);
}

/** Each sent row's key, and the keys of those that are no copy of the row stored at their place. */
function keyedColumn(column: ComparedColumn): KeyedColumn {
  const { sent, stored, mayHoldVerdicts } = column;
  const keys = sent.map(rowKey);
  const displaced = keys.filter((key, index) => {
    const row = sent[index];
    if (!row || isEmptyRow(row)) return false;
    return !isCopy({ key, row: stored[index], mayHoldVerdicts });
  });
  return { ...column, keys, displaced };
}

const isShorter = ({ sent, stored }: ComparedColumn): boolean =>
  sent.some((row) => !isEmptyRow(row)) &&
  sent.length <= stored.findLastIndex((row) => !isEmptyRow(row));

function addCopies({
  matches,
  copies,
  of,
}: {
  matches: Map<string, Match>;
  copies: readonly ResultRow[];
  of: StoredRow;
}): void {
  for (const copy of copies) {
    const key = rowKey(copy);
    const held = matches.get(key);
    // Stored rows that say the same are one match: either gives the same result.
    const isOnly = held === undefined || (held !== "several" && held.key === of.key);
    matches.set(key, isOnly ? of : "several");
  }
}

function indexedColumn(column: KeyedColumn): IndexedColumn {
  const withText = new Map<string, Match>();
  const withoutText = new Map<string, Match>();
  for (const row of column.stored) {
    if (isEmptyRow(row)) continue;
    const of = { row, key: rowKey(row) };
    const copies = copiesOfRow({ row, mayHoldVerdicts: column.mayHoldVerdicts });
    addCopies({ matches: withText, copies: copies.withText, of });
    addCopies({ matches: withoutText, copies: copies.withoutText, of });
  }
  return { ...column, withText, withoutText };
}

const holdsStoredText = ({ sent, keys, withText, mayHoldVerdicts }: IndexedColumn): boolean =>
  sent.some((row, index) => {
    const key = keys[index];
    if (key === undefined || !withText.has(key)) return false;
    return rowKey(rowWithoutText({ row, isVerdict: mayHoldVerdicts })) !== key;
  });

function onlyMatch(one: Match | undefined, other: Match | undefined): Match | undefined {
  if (!one || !other) return one ?? other;
  if (one === "several" || other === "several") return "several";
  return one.key === other.key ? one : "several";
}

/**
 * Where to find the rows of a save whose rows moved, or null when every row is at its place. Rows
 * moved when a column got shorter, or when one is a copy of a stored row at another place.
 */
export function movedRowsOf(columns: readonly ComparedColumn[]): MovedRows | null {
  const keyed = columns.map(keyedColumn);
  if (!keyed.some((column) => isShorter(column) || column.displaced.length > 0)) return null;

  const indexed = keyed.map(indexedColumn);
  const hasMoved = indexed.some(
    (column) =>
      isShorter(column) ||
      column.displaced.some((key) => column.withText.has(key) || column.withoutText.has(key)),
  );
  if (!hasMoved) return null;

  const readsText = indexed.some(holdsStoredText);
  const byId = new Map(indexed.map((column) => [column.id, column]));
  return {
    readsText,
    find: ({ columnId, index }) => {
      const column = byId.get(columnId);
      const key = column?.keys[index];
      if (!column || key === undefined) return undefined;
      const whole = column.withText.get(key);
      return readsText ? whole : onlyMatch(whole, column.withoutText.get(key));
    },
  };
}
