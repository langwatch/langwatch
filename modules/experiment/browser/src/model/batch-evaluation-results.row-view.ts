/**
 * Sorting and filtering the result rows in the browser, column by column. Every column kind has
 * a reader that says what its cells hold; a new kind adds a reader and the filters it accepts,
 * and the rest follows.
 */
import { rowCostOf } from "./batch-evaluation-results.row-cost.ts";
import { asJson, parseJsonPath, selectJsonPath } from "./json-path.ts";

/** The parts of a result evaluator cell this reads. */
export type ViewEvaluatorCell = {
  evaluatorId: string;
  evaluatorName: string;
  status: "processed" | "skipped" | "error";
  score?: number | null;
  passed?: boolean | null;
  label?: string | null;
  cost?: number | null;
};

/** The thumbs people gave one output. */
export type CellRating = { up: number; down: number };

/** The parts of a result target cell this reads. */
export type ViewTargetCell = {
  output: unknown;
  cost: number | null;
  duration: number | null;
  error: string | null;
  evaluatorResults: ViewEvaluatorCell[];
  /** Absent until the ratings are put on the rows with `withRatings`. */
  rating?: CellRating | null;
};

/** The parts of a result row this reads. */
export type ViewRow = {
  datasetEntry: Record<string, unknown>;
  targets: Record<string, ViewTargetCell>;
};

export type ResultColumn =
  /** The whole row, for filters that read every target and check at once. */
  | { kind: "row" }
  | { kind: "dataset"; column: string }
  | { kind: "target"; targetId: string }
  | { kind: "evaluator"; targetId: string; evaluatorId: string }
  | { kind: "rating"; targetId: string };

export type ResultColumnKind = ResultColumn["kind"];

/** What a target column can be sorted by besides its output. */
export type ResultSortField = "value" | "cost" | "duration" | "score";

export type ResultSort = {
  column: ResultColumn;
  field: ResultSortField;
  direction: "asc" | "desc";
};

export type JsonPathOperator = "exists" | "equals" | "contains";

export type ResultFilter =
  /** Cells holding `text`, in any case; `negate` keeps the cells that do not. */
  | { column: ResultColumn; type: "contains"; text: string; negate?: boolean }
  /** Blank cells, or with `empty: false` the cells holding anything. */
  | { column: ResultColumn; type: "empty"; empty: boolean }
  | {
      column: ResultColumn;
      type: "jsonPath";
      path: string;
      operator: JsonPathOperator;
      value: string;
    }
  | { column: ResultColumn; type: "outcome"; outcome: string }
  | {
      column: ResultColumn;
      type: "score";
      min: number | null;
      max: number | null;
      /** A bound is inclusive unless marked exclusive, so "below 0.4" is `max: 0.4` exclusive. */
      minExclusive?: boolean;
      maxExclusive?: boolean;
    }
  | { column: ResultColumn; type: "label"; label: string }
  /** Rows where a check failed or errored, or a target errored. */
  | { column: ResultColumn; type: "anyFailed" };

export type ResultFilterType = ResultFilter["type"];

export type ResultRowView = {
  sort: ResultSort | null;
  filters: ResultFilter[];
};

export const EMPTY_ROW_VIEW: ResultRowView = { sort: null, filters: [] };

export const ROW_COLUMN: ResultColumn = { kind: "row" };

/** The preset that keeps rows where any check failed, as one more filter in the list. */
export const ANY_CHECK_FAILED: ResultFilter = { column: ROW_COLUMN, type: "anyFailed" };

type ColumnOf<K extends ResultColumnKind> = Extract<ResultColumn, { kind: K }>;

type OutcomeOption = { value: string; label: string };

type ColumnReader<C extends ResultColumn> = {
  filters: readonly ResultFilterType[];
  outcomes?: readonly OutcomeOption[];
  sortFields: readonly ResultSortField[];
  value: (row: ViewRow, column: C) => unknown;
  sortValue: (row: ViewRow, column: C, field: ResultSortField) => unknown;
  /** A cell can hold more than one outcome: an output rated both up and down. */
  outcome?: (row: ViewRow, column: C) => string | readonly string[] | null;
  score?: (row: ViewRow, column: C) => number | null;
  label?: (row: ViewRow, column: C) => string | null;
};

const evaluatorResultOf = (
  row: ViewRow,
  column: ColumnOf<"evaluator">,
): ViewEvaluatorCell | undefined =>
  row.targets[column.targetId]?.evaluatorResults.find(
    (result) => result.evaluatorId === column.evaluatorId,
  );

const targetOf = (row: ViewRow, column: ColumnOf<"target">): ViewTargetCell | undefined =>
  row.targets[column.targetId];

/** The thumbs on a cell as outcomes; a cell nobody rated is "none". */
export const ratingOutcomesOf = (rating: CellRating | null | undefined): string[] => {
  const outcomes = [];
  if (rating && rating.up > 0) outcomes.push("up");
  if (rating && rating.down > 0) outcomes.push("down");
  return outcomes.length > 0 ? outcomes : ["none"];
};

/** A rated cell sorts by thumbs up minus thumbs down; an unrated one is blank. */
const ratingBalanceOf = (rating: CellRating | null | undefined): number | null =>
  rating && rating.up + rating.down > 0 ? rating.up - rating.down : null;

export const evaluatorOutcomeOf = (result: ViewEvaluatorCell | undefined): string | null => {
  if (!result) return null;
  if (result.status === "error") return "error";
  if (result.status === "skipped") return "skipped";
  if (result.passed === true) return "passed";
  if (result.passed === false) return "failed";
  return null;
};

const COLUMN_READERS: { [K in ResultColumnKind]: ColumnReader<ColumnOf<K>> } = {
  row: {
    filters: ["anyFailed"],
    sortFields: [],
    value: () => null,
    sortValue: () => null,
  },
  dataset: {
    filters: ["contains", "empty", "jsonPath"],
    sortFields: ["value"],
    value: (row, column) => row.datasetEntry[column.column],
    sortValue: (row, column) => row.datasetEntry[column.column],
  },
  target: {
    filters: ["contains", "empty", "jsonPath", "outcome"],
    outcomes: [
      { value: "error", label: "Errored" },
      { value: "succeeded", label: "Ran without error" },
    ],
    sortFields: ["value", "cost", "duration"],
    value: (row, column) => targetOf(row, column)?.output,
    sortValue: (row, column, field) => {
      const target = targetOf(row, column);
      // The cost the row shows: its target plus its evaluations.
      if (field === "cost") return target ? (rowCostOf(target)?.total ?? null) : undefined;
      if (field === "duration") return target?.duration;
      return target?.output;
    },
    outcome: (row, column) => {
      const target = targetOf(row, column);
      if (!target) return null;
      return target.error ? "error" : "succeeded";
    },
  },
  evaluator: {
    filters: ["outcome", "score", "label"],
    outcomes: [
      { value: "passed", label: "Passed" },
      { value: "failed", label: "Failed" },
      { value: "error", label: "Errored" },
      { value: "skipped", label: "Skipped" },
    ],
    sortFields: ["score"],
    value: (row, column) => evaluatorResultOf(row, column)?.score,
    sortValue: (row, column) => evaluatorResultOf(row, column)?.score,
    outcome: (row, column) => evaluatorOutcomeOf(evaluatorResultOf(row, column)),
    score: (row, column) => evaluatorResultOf(row, column)?.score ?? null,
    label: (row, column) => evaluatorResultOf(row, column)?.label ?? null,
  },
  rating: {
    filters: ["outcome"],
    outcomes: [
      { value: "up", label: "Thumbs up" },
      { value: "down", label: "Thumbs down" },
      { value: "none", label: "Not rated" },
    ],
    sortFields: ["value"],
    value: (row, column) => ratingBalanceOf(row.targets[column.targetId]?.rating),
    sortValue: (row, column) => ratingBalanceOf(row.targets[column.targetId]?.rating),
    outcome: (row, column) => {
      const target = row.targets[column.targetId];
      return target ? ratingOutcomesOf(target.rating) : null;
    },
  },
};

/**
 * The rows with each output's thumbs put on its cell, read through `ratingOf`, so a rating column
 * can filter and sort them.
 */
export const withRatings = <R extends ViewRow>({
  rows,
  ratingOf,
}: {
  rows: readonly R[];
  ratingOf: (input: { row: R; targetId: string }) => CellRating | null;
}): R[] =>
  rows.map((row) => ({
    ...row,
    targets: Object.fromEntries(
      Object.entries(row.targets).map(([targetId, target]) => [
        targetId,
        { ...target, rating: ratingOf({ row, targetId }) },
      ]),
    ),
  }));

/** Whether a view reads ratings, so the rows need them first. */
export const viewReadsRatings = (view: ResultRowView): boolean =>
  view.sort?.column.kind === "rating" ||
  view.filters.some((filter) => filter.column.kind === "rating");

const readerOf = (column: ResultColumn): ColumnReader<ResultColumn> =>
  COLUMN_READERS[column.kind] as ColumnReader<ResultColumn>;

/** The filters a column of this kind accepts. */
export const filterTypesOf = (column: ResultColumn): readonly ResultFilterType[] =>
  readerOf(column).filters;

/** The outcomes a column of this kind can be filtered to. */
export const outcomeOptionsOf = (column: ResultColumn): readonly OutcomeOption[] =>
  readerOf(column).outcomes ?? [];

export const sortFieldsOf = (column: ResultColumn): readonly ResultSortField[] =>
  readerOf(column).sortFields;

/** A stable key per column, so a filter or sort names the column it belongs to. */
export const columnKeyOf = (column: ResultColumn): string => {
  switch (column.kind) {
    case "row":
      return "row";
    case "dataset":
      return `dataset:${column.column}`;
    case "target":
      return `target:${column.targetId}`;
    case "evaluator":
      return `evaluator:${column.targetId}:${column.evaluatorId}`;
    case "rating":
      return `rating:${column.targetId}`;
  }
};

export const filterKeyOf = (filter: Pick<ResultFilter, "column" | "type">): string =>
  `${columnKeyOf(filter.column)}#${filter.type}`;

/** Text a cell is searched by: strings as they are, anything else as JSON. */
export const cellText = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
};

const matchesJsonPath = (
  value: unknown,
  filter: Extract<ResultFilter, { type: "jsonPath" }>,
): boolean => {
  const parsed = parseJsonPath(filter.path);
  // A path that does not parse is refused before it is applied; one that slips through keeps all.
  if (!parsed.ok) return true;
  const nodes = selectJsonPath(asJson(value), parsed.segments).filter((n) => n !== undefined);
  const wanted = filter.value.trim().toLowerCase();
  switch (filter.operator) {
    case "exists":
      return nodes.length > 0;
    case "equals":
      return nodes.some((node) => cellText(node).toLowerCase() === wanted);
    case "contains":
      return nodes.some((node) => cellText(node).toLowerCase().includes(wanted));
  }
};

const matchesFilter = (row: ViewRow, filter: ResultFilter): boolean => {
  const reader = readerOf(filter.column);
  switch (filter.type) {
    case "contains": {
      const found = cellText(reader.value(row, filter.column))
        .toLowerCase()
        .includes(filter.text.trim().toLowerCase());
      return filter.negate ? !found : found;
    }
    case "empty":
      return isEmptyCell(reader.value(row, filter.column)) === filter.empty;
    case "jsonPath":
      return matchesJsonPath(reader.value(row, filter.column), filter);
    case "outcome": {
      const outcome = reader.outcome?.(row, filter.column) ?? null;
      if (typeof outcome === "string" || outcome === null) return outcome === filter.outcome;
      return outcome.includes(filter.outcome);
    }
    case "score":
      return scoreInBounds(reader.score?.(row, filter.column) ?? null, filter);
    case "label":
      return (
        (reader.label?.(row, filter.column) ?? "").trim().toLowerCase() ===
        filter.label.trim().toLowerCase()
      );
    case "anyFailed":
      return hasFailedCheck(row);
  }
};

/** Whether a score sits within a filter's bounds; a row with no score never does. */
const scoreInBounds = (
  score: number | null,
  bounds: Extract<ResultFilter, { type: "score" }>,
): boolean => {
  if (score === null) return false;
  const { min, max, minExclusive, maxExclusive } = bounds;
  const aboveMin = min === null || score > min || (!minExclusive && score === min);
  const belowMax = max === null || score < max || (!maxExclusive && score === max);
  return aboveMin && belowMax;
};

/** A cell with nothing in it: no value, blank text, or an empty list or object. */
const isEmptyCell = (value: unknown): boolean => {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value).length === 0;
  return false;
};

/** A row where a check failed, a check errored or a target errored. */
export const hasFailedCheck = (row: ViewRow): boolean =>
  Object.values(row.targets).some(
    (target) =>
      !!target.error ||
      target.evaluatorResults.some((result) => {
        const outcome = evaluatorOutcomeOf(result);
        return outcome === "failed" || outcome === "error";
      }),
  );

export const rowMatchesView = (row: ViewRow, view: ResultRowView): boolean =>
  view.filters.every((filter) => matchesFilter(row, filter));

const isBlank = (value: unknown) => value === null || value === undefined || value === "";

const comparableOf = (value: unknown): number | string => {
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(value)) return Number(value);
  return cellText(value);
};

/** Ascending order of two cells; numbers before text, numbers by value, text naturally. */
export const compareCells = (a: unknown, b: unknown): number => {
  const left = comparableOf(a);
  const right = comparableOf(b);
  if (typeof left === "number" && typeof right === "number") return left - right;
  if (typeof left === "number") return -1;
  if (typeof right === "number") return 1;
  return left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" });
};

const sortValueOf = (rows: ViewRow[], sort: ResultSort): unknown => {
  const reader = readerOf(sort.column);
  for (const row of rows) {
    const value = reader.sortValue(row, sort.column, sort.field);
    if (!isBlank(value)) return value;
  }
  return undefined;
};

/**
 * Filters and sorts items that each stand for one or more result rows: one in a single run, one
 * per run in a comparison. An item is kept when any of its rows matches, and sorts by the first
 * row that has a value. Blank cells sort last either way; ties keep their order.
 */
export const applyRowView = <T>({
  items,
  view,
  rowsOf,
}: {
  items: readonly T[];
  view: ResultRowView;
  rowsOf: (item: T) => ViewRow[];
}): T[] => {
  const kept = items.filter((item) => rowsOf(item).some((row) => rowMatchesView(row, view)));
  const sort = view.sort;
  if (!sort) return kept;
  const sign = sort.direction === "asc" ? 1 : -1;
  return kept
    .map((item, position) => ({ item, position, value: sortValueOf(rowsOf(item), sort) }))
    .toSorted((a, b) => {
      const aBlank = isBlank(a.value);
      const bBlank = isBlank(b.value);
      if (aBlank && bBlank) return a.position - b.position;
      if (aBlank) return 1;
      if (bBlank) return -1;
      return sign * compareCells(a.value, b.value) || a.position - b.position;
    })
    .map(({ item }) => item);
};

/** Whether a view narrows or reorders anything. */
export const isViewActive = (view: ResultRowView): boolean =>
  view.filters.length > 0 || view.sort !== null;

/** The evaluators that scored a target in these rows, in first-seen order, with their labels. */
export const evaluatorsOfTarget = ({
  rows,
  targetId,
}: {
  rows: ViewRow[];
  targetId: string;
}): { evaluatorId: string; name: string; labels: string[] }[] => {
  const byId = new Map<string, { evaluatorId: string; name: string; labels: Set<string> }>();
  for (const row of rows) {
    for (const result of row.targets[targetId]?.evaluatorResults ?? []) {
      const entry = byId.get(result.evaluatorId) ?? {
        evaluatorId: result.evaluatorId,
        name: result.evaluatorName,
        labels: new Set<string>(),
      };
      if (result.label) entry.labels.add(result.label);
      byId.set(result.evaluatorId, entry);
    }
  }
  return [...byId.values()].map((entry) => ({ ...entry, labels: [...entry.labels].toSorted() }));
};

/** A filter in a few words, for the chip that shows it is on. */
export const describeFilter = (filter: ResultFilter): string => {
  switch (filter.type) {
    case "contains":
      return `${filter.negate ? "does not contain" : "contains"} "${filter.text}"`;
    case "empty":
      return filter.empty ? "is empty" : "is not empty";
    case "jsonPath":
      return filter.operator === "exists"
        ? `${filter.path} exists`
        : `${filter.path} ${filter.operator} "${filter.value}"`;
    case "outcome":
      return (
        outcomeOptionsOf(filter.column).find((o) => o.value === filter.outcome)?.label ??
        filter.outcome
      );
    case "score":
      return describeScore(filter);
    case "label":
      return `label is "${filter.label}"`;
    case "anyFailed":
      return "Any check failed";
  }
};

const describeScore = ({
  min,
  max,
  minExclusive,
  maxExclusive,
}: Extract<ResultFilter, { type: "score" }>): string => {
  const low = `${minExclusive ? ">" : "≥"} ${min}`;
  const high = `${maxExclusive ? "<" : "≤"} ${max}`;
  if (min === null) return `score ${high}`;
  if (max === null) return `score ${low}`;
  const inclusive = !minExclusive && !maxExclusive;
  if (inclusive && min === max) return `score = ${min}`;
  return inclusive ? `score ${min} to ${max}` : `score ${low} and ${high}`;
};

const SORT_FIELD_WORDS: Record<ResultSortField, string> = {
  value: "value",
  cost: "cost",
  duration: "duration",
  score: "score",
};

/** A sort in a few words: what it reads and which way. */
export const describeSort = (sort: ResultSort): string =>
  `${SORT_FIELD_WORDS[sort.field]}, ${sort.direction === "asc" ? "ascending" : "descending"}`;
