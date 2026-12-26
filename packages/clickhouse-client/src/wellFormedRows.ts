/// <reference lib="es2024.string" />
type Row = Readonly<Record<string, unknown>>;

/**
 * The rows with half of a surrogate pair replaced by U+FFFD, in every string and key they hold.
 * ClickHouse refuses the whole insert for one such half, and one that does not wait for its
 * flush tells nobody. Rows without one, nearly all of them, are returned as they are.
 */
export function wellFormedRows(rows: readonly Row[]): readonly Row[] {
  if (isWellFormed(rows)) return rows;
  return rows.map((row) => (isWellFormed(row) ? row : repairedRow(row)));
}

/** Only what JSON writes key by key: a `Date` and its like write themselves. */
function isPlainObject(value: unknown): value is Row {
  if (value === null || typeof value !== "object") return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isWellFormed(value: unknown): boolean {
  if (typeof value === "string") return value.isWellFormed();
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!isWellFormed(item)) return false;
    }
    return true;
  }
  if (!isPlainObject(value)) return true;
  for (const key of Object.keys(value)) {
    if (!key.isWellFormed() || !isWellFormed(value[key])) return false;
  }
  return true;
}

function repaired(value: unknown): unknown {
  if (typeof value === "string") return value.toWellFormed();
  if (Array.isArray(value)) return value.map((item) => repaired(item));
  return isPlainObject(value) ? repairedRow(value) : value;
}

function repairedRow(row: Row): Row {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key.toWellFormed(), repaired(value)]),
  );
}
