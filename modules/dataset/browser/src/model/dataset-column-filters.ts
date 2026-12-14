/**
 * Pure rules for the dataset editor's column filters: one condition per column, the chip text,
 * and which values a column may offer for a one-click pick.
 */
import type { DatasetColumnFilter, DatasetColumnType } from "@langwatch/dataset-contract";

import { JSON_LIKE_TYPES } from "./editable-cell-value.ts";

export type ColumnFilter = DatasetColumnFilter;

/** More distinct values than this and a column is free text, not a set of labels. */
export const SEEN_VALUES_MAX_DISTINCT = 12;
/** A value longer than this is not a label. */
export const SEEN_VALUE_MAX_LENGTH = 60;

/** Sets or replaces the filter of its column; a blank `contains` removes it. */
export const setColumnFilter = ({
  filters,
  filter,
}: {
  filters: readonly ColumnFilter[];
  filter: ColumnFilter;
}): ColumnFilter[] => {
  const others = filters.filter((existing) => existing.column !== filter.column);
  if (filter.operator === "contains" && !filter.value.trim()) return others;
  const next = filter.operator === "contains" ? { ...filter, value: filter.value.trim() } : filter;
  const index = filters.findIndex((existing) => existing.column === filter.column);
  if (index === -1) return [...others, next];
  return filters.map((existing, at) => (at === index ? next : existing));
};

export const removeColumnFilter = ({
  filters,
  column,
}: {
  filters: readonly ColumnFilter[];
  column: string;
}): ColumnFilter[] => filters.filter((filter) => filter.column !== column);

/** Keeps only the filters whose column the dataset still has. */
export const dropFiltersOfMissingColumns = ({
  filters,
  columnNames,
}: {
  filters: readonly ColumnFilter[];
  columnNames: readonly string[];
}): ColumnFilter[] => filters.filter((filter) => columnNames.includes(filter.column));

/** "label is spam", "text contains refund", "label is empty". */
export const columnFilterLabel = ({
  filter,
  isHidden = false,
}: {
  filter: ColumnFilter;
  isHidden?: boolean;
}): string => {
  const operator = filter.operator === "is" ? "is" : "contains";
  const value = filter.operator === "is" && filter.value === "" ? "empty" : filter.value;
  return `${filter.column} ${operator} ${value}${isHidden ? " (hidden column)" : ""}`;
};

export type SeenValues = Record<string, ReadonlySet<string>>;

/** The distinct values each column held in rows read so far, merged into what was seen before. */
export const accumulateSeenValues = ({
  seen,
  columnNames,
  records,
}: {
  seen: SeenValues;
  columnNames: readonly string[];
  records: readonly Record<string, string>[];
}): SeenValues => {
  const next: Record<string, Set<string>> = Object.create(null);
  for (const name of columnNames) {
    const values = new Set(Object.hasOwn(seen, name) ? seen[name] : []);
    for (const record of records) {
      // Past the cap the column is free text; stop growing the set.
      if (values.size > SEEN_VALUES_MAX_DISTINCT) break;
      values.add(record[name] ?? "");
    }
    next[name] = values;
  }
  return next;
};

/**
 * The values to offer as one-click picks, or none: only a column of a few short labels, never
 * json-like, image or file content.
 */
export const offeredValues = ({
  seen,
  column,
  type,
}: {
  seen: SeenValues;
  column: string;
  type: DatasetColumnType;
}): string[] => {
  if (JSON_LIKE_TYPES.includes(type) || type === "image" || type === "file") return [];
  const values = [...(Object.hasOwn(seen, column) ? (seen[column] ?? []) : [])];
  if (values.length > SEEN_VALUES_MAX_DISTINCT) return [];
  if (values.some((value) => value.length > SEEN_VALUE_MAX_LENGTH)) return [];
  return values.toSorted((a, b) => a.localeCompare(b));
};

/**
 * A stored value as the editor shows it in a cell: empty for null, JSON text for structures.
 * The server's filter rule (dataset-search.rules.ts) mirrors this one.
 */
export const cellText = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
};
