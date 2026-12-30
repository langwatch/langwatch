/**
 * Pure rules for hiding dataset columns in the editor. Hidden state is the reader's own choice,
 * kept as the list of hidden names; it never touches the dataset or the editor's store.
 */
import { z } from "zod";

const hiddenNamesSchema = z.array(z.string());

export const hiddenColumnsStorageKey = ({
  projectId,
  datasetId,
}: {
  projectId: string;
  datasetId: string;
}): string => `datasets:hidden-columns:${projectId}:${datasetId}`;

/** Stored text as hidden names; anything unreadable means nothing is hidden. */
export const parseHiddenColumns = (raw: string | null): string[] => {
  if (raw === null) return [];
  try {
    const parsed = hiddenNamesSchema.safeParse(JSON.parse(raw));
    return parsed.success ? [...new Set(parsed.data)] : [];
  } catch {
    return [];
  }
};

/** The columns to draw: all of them when hiding would leave none. */
export const visibleColumnsOf = <T extends { name: string }>({
  columns,
  hidden,
}: {
  columns: readonly T[];
  hidden: readonly string[];
}): T[] => {
  const visible = columns.filter((column) => !hidden.includes(column.name));
  return visible.length === 0 ? [...columns] : visible;
};

/**
 * Hidden names the dataset still has, in the order stored. Names covering every column are
 * dropped, since the grid then shows all and the hidden list must not outlive that.
 */
export const pruneHiddenColumns = ({
  hidden,
  columnNames,
}: {
  hidden: readonly string[];
  columnNames: readonly string[];
}): string[] => {
  const kept = hidden.filter((name) => columnNames.includes(name));
  const coversAll = columnNames.length > 0 && columnNames.every((name) => kept.includes(name));
  return coversAll ? [] : kept;
};

export const setColumnHidden = ({
  hidden,
  name,
  isHidden,
}: {
  hidden: readonly string[];
  name: string;
  isHidden: boolean;
}): string[] => {
  const others = hidden.filter((existing) => existing !== name);
  return isHidden ? [...others, name] : others;
};
