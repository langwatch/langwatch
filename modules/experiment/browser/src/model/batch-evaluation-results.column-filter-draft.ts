/** A column's filter form: read from the applied view, checked, and turned back into filters. */
import {
  columnKeyOf,
  filterKeyOf,
  type JsonPathOperator,
  type ResultColumn,
  type ResultColumnKind,
  type ResultFilter,
  type ResultFilterType,
  type ResultRowView,
  type ResultSort,
  type ResultSortField,
} from "./batch-evaluation-results.row-view.ts";
import { parseJsonPath } from "./json-path.ts";

/** How a text field matches its cells. */
export type TextOperator = "contains" | "notContains" | "empty" | "notEmpty";

/** How a score field compares, so "score < 0.4" is one pick and one number. */
export type ScoreOperator = "lt" | "lte" | "gt" | "gte" | "eq" | "between";

export const SCORE_OPERATOR_LABELS: Record<ScoreOperator, string> = {
  lt: "<",
  lte: "≤",
  gt: ">",
  gte: "≥",
  eq: "=",
  between: "between",
};

export const TEXT_OPERATOR_LABELS: Record<TextOperator, string> = {
  contains: "contains",
  notContains: "does not contain",
  empty: "is empty",
  notEmpty: "is not empty",
};

export type EvaluatorDraft = {
  outcome: string;
  scoreOperator: ScoreOperator;
  /** The number compared against, or the low end of "between". */
  score: string;
  /** The high end of "between". */
  scoreTo: string;
  label: string;
};

export const EMPTY_EVALUATOR_DRAFT: EvaluatorDraft = {
  outcome: "",
  scoreOperator: "lt",
  score: "",
  scoreTo: "",
  label: "",
};

export type ColumnFilterDraft = {
  textOperator: TextOperator;
  contains: string;
  path: string;
  operator: JsonPathOperator;
  pathValue: string;
  outcome: string;
  /** The thumbs a target's outputs are filtered to; empty keeps every rating. */
  rating: string;
  evaluators: Record<string, EvaluatorDraft>;
};

export type DraftErrors = { path?: string; score?: Record<string, string> };

type FilterKey = { column: ResultColumn; type: ResultFilterType };

export type DraftResult =
  | { ok: true; set: ResultFilter[]; clear: FilterKey[] }
  | { ok: false; errors: DraftErrors };

export const evaluatorColumnOf = (column: ResultColumn, evaluatorId: string): ResultColumn => ({
  kind: "evaluator",
  targetId: column.kind === "target" || column.kind === "evaluator" ? column.targetId : "",
  evaluatorId,
});

const ratingColumn = (column: ResultColumn): ResultColumn | null =>
  column.kind === "target" ? { kind: "rating", targetId: column.targetId } : null;

/** The rating and evaluator columns a target's control also sorts and filters. */
export const belongsToColumn = ({
  column,
  other,
}: {
  column: ResultColumn;
  other: ResultColumn;
}): boolean =>
  columnKeyOf(other) === columnKeyOf(column) ||
  (column.kind === "target" &&
    (other.kind === "evaluator" || other.kind === "rating") &&
    other.targetId === column.targetId);

const findFilter = <T extends ResultFilterType>(
  view: ResultRowView,
  column: ResultColumn,
  type: T,
): Extract<ResultFilter, { type: T }> | undefined =>
  view.filters.find((f) => filterKeyOf(f) === filterKeyOf({ column, type })) as
    | Extract<ResultFilter, { type: T }>
    | undefined;

const textOperatorOf = (view: ResultRowView, column: ResultColumn): TextOperator => {
  const empty = findFilter(view, column, "empty");
  if (empty) return empty.empty ? "empty" : "notEmpty";
  return findFilter(view, column, "contains")?.negate ? "notContains" : "contains";
};

/** The operator and numbers a score filter reads as in the form. */
export const scoreDraftOf = (
  score: Extract<ResultFilter, { type: "score" }> | undefined,
): Pick<EvaluatorDraft, "scoreOperator" | "score" | "scoreTo"> => {
  if (!score) return { scoreOperator: "lt", score: "", scoreTo: "" };
  const { min, max } = score;
  if (min !== null && max !== null) {
    if (min === max && !score.minExclusive && !score.maxExclusive) {
      return { scoreOperator: "eq", score: String(min), scoreTo: "" };
    }
    return { scoreOperator: "between", score: String(min), scoreTo: String(max) };
  }
  if (min !== null) {
    return { scoreOperator: score.minExclusive ? "gt" : "gte", score: String(min), scoreTo: "" };
  }
  return { scoreOperator: score.maxExclusive ? "lt" : "lte", score: String(max), scoreTo: "" };
};

const evaluatorDraftOf = (view: ResultRowView, evaluator: ResultColumn): EvaluatorDraft => ({
  outcome: findFilter(view, evaluator, "outcome")?.outcome ?? "",
  ...scoreDraftOf(findFilter(view, evaluator, "score")),
  label: findFilter(view, evaluator, "label")?.label ?? "",
});

export const draftOf = ({
  view,
  column,
  evaluatorIds,
}: {
  view: ResultRowView;
  column: ResultColumn;
  evaluatorIds: string[];
}): ColumnFilterDraft => {
  const jsonPath = findFilter(view, column, "jsonPath");
  const rating = ratingColumn(column);
  return {
    textOperator: textOperatorOf(view, column),
    contains: findFilter(view, column, "contains")?.text ?? "",
    path: jsonPath?.path ?? "",
    operator: jsonPath?.operator ?? "exists",
    pathValue: jsonPath?.value ?? "",
    outcome: findFilter(view, column, "outcome")?.outcome ?? "",
    rating: (rating && findFilter(view, rating, "outcome")?.outcome) ?? "",
    evaluators: Object.fromEntries(
      evaluatorIds.map((id) => [id, evaluatorDraftOf(view, evaluatorColumnOf(column, id))]),
    ),
  };
};

const numberOf = (text: string): number | null | "invalid" => {
  if (text.trim() === "") return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : "invalid";
};

type ScoreBounds = Pick<
  Extract<ResultFilter, { type: "score" }>,
  "min" | "max" | "minExclusive" | "maxExclusive"
>;

/** The bounds a score draft sets, none when it is blank, or why it cannot be read. */
const scoreBoundsOf = (draft: EvaluatorDraft): ScoreBounds | null | { error: string } => {
  const value = numberOf(draft.score);
  const to = draft.scoreOperator === "between" ? numberOf(draft.scoreTo) : null;
  if (value === "invalid" || to === "invalid")
    return { error: "Scores are numbers, for example 0.5" };
  if (value === null && to === null) return null;
  switch (draft.scoreOperator) {
    case "between":
      if (value !== null && to !== null && value > to) {
        return { error: "The lowest score is above the highest" };
      }
      return { min: value, max: to };
    case "eq":
      return { min: value, max: value };
    case "lt":
      return { min: null, max: value, maxExclusive: true };
    case "lte":
      return { min: null, max: value };
    case "gt":
      return { min: value, max: null, minExclusive: true };
    case "gte":
      return { min: value, max: null };
  }
};

/** The filters one evaluator's fields set and clear, or why its score cannot be read. */
export const resolveEvaluatorDraft = ({
  evaluator,
  draft,
}: {
  evaluator: ResultColumn;
  draft: EvaluatorDraft;
}): { set: ResultFilter[]; clear: FilterKey[]; error?: string } => {
  const set: ResultFilter[] = [];
  const clear: FilterKey[] = [];
  if (draft.outcome) set.push({ column: evaluator, type: "outcome", outcome: draft.outcome });
  else clear.push({ column: evaluator, type: "outcome" });
  if (draft.label) set.push({ column: evaluator, type: "label", label: draft.label });
  else clear.push({ column: evaluator, type: "label" });
  const bounds = scoreBoundsOf(draft);
  if (bounds && "error" in bounds) return { set, clear, error: bounds.error };
  if (bounds) set.push({ column: evaluator, type: "score", ...bounds });
  else clear.push({ column: evaluator, type: "score" });
  return { set, clear };
};

/** The JSONPath filter a draft sets, or why its path cannot be read. */
const jsonPathFilter = ({
  column,
  draft,
}: {
  column: ResultColumn;
  draft: ColumnFilterDraft;
}): { filter?: ResultFilter; error?: string } => {
  const path = draft.path.trim();
  if (!path) return {};
  const parsed = parseJsonPath(draft.path);
  if (!parsed.ok) return { error: parsed.error };
  return {
    filter: { column, type: "jsonPath", path, operator: draft.operator, value: draft.pathValue },
  };
};

/** The text filter a draft sets: contains or not, or empty or not; nothing for blank text. */
const textFilters = ({
  column,
  draft,
}: {
  column: ResultColumn;
  draft: ColumnFilterDraft;
}): { set: ResultFilter[]; clear: FilterKey[] } => {
  const { textOperator } = draft;
  if (textOperator === "empty" || textOperator === "notEmpty") {
    return {
      set: [{ column, type: "empty", empty: textOperator === "empty" }],
      clear: [{ column, type: "contains" }],
    };
  }
  const clear: FilterKey[] = [{ column, type: "empty" }];
  if (!draft.contains.trim()) return { set: [], clear: [...clear, { column, type: "contains" }] };
  const negate = textOperator === "notContains";
  return {
    set: [{ column, type: "contains", text: draft.contains, ...(negate ? { negate } : {}) }],
    clear,
  };
};

/** The filters a submitted form sets and clears, or why it cannot be applied. */
export const resolveDraft = ({
  column,
  draft,
}: {
  column: ResultColumn;
  draft: ColumnFilterDraft;
}): DraftResult => {
  const set: ResultFilter[] = [];
  const clear: FilterKey[] = [];
  const errors: DraftErrors = {};

  const text = textFilters({ column, draft });
  set.push(...text.set);
  clear.push(...text.clear);

  const pathResult = jsonPathFilter({ column, draft });
  if (pathResult.filter) set.push(pathResult.filter);
  else if (pathResult.error) errors.path = pathResult.error;
  else clear.push({ column, type: "jsonPath" });

  if (draft.outcome) set.push({ column, type: "outcome", outcome: draft.outcome });
  else clear.push({ column, type: "outcome" });

  const rating = ratingColumn(column);
  if (rating && draft.rating) set.push({ column: rating, type: "outcome", outcome: draft.rating });
  else if (rating) clear.push({ column: rating, type: "outcome" });

  for (const [id, evaluatorDraft] of Object.entries(draft.evaluators)) {
    const result = resolveEvaluatorDraft({
      evaluator: evaluatorColumnOf(column, id),
      draft: evaluatorDraft,
    });
    set.push(...result.set);
    clear.push(...result.clear);
    if (result.error) errors.score = { ...errors.score, [id]: result.error };
  }

  if (errors.path || errors.score) return { ok: false, errors };
  return { ok: true, set, clear };
};

/** Whether any filter applies to the column or to one of its evaluators. */
export const columnHasFilter = ({
  view,
  column,
}: {
  view: ResultRowView;
  column: ResultColumn;
}): boolean => view.filters.some((filter) => belongsToColumn({ column, other: filter.column }));

/** What a header's sort button orders a column by when it starts sorting. */
const HEADER_SORT_FIELD: Record<ResultColumnKind, ResultSortField> = {
  row: "value",
  dataset: "value",
  target: "value",
  evaluator: "score",
  rating: "value",
};

/**
 * The sort after a click on a column header's sort button: ascending, then descending, then off.
 * A column already sorted by one of its own values (a target's cost) keeps that value.
 */
export const nextHeaderSort = ({
  current,
  column,
}: {
  current: ResultSort | null;
  column: ResultColumn;
}): ResultSort | null => {
  if (!current || !belongsToColumn({ column, other: current.column })) {
    return { column, field: HEADER_SORT_FIELD[column.kind], direction: "asc" };
  }
  return current.direction === "asc" ? { ...current, direction: "desc" } : null;
};
