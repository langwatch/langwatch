import {
  columnKeyOf,
  filterKeyOf,
  type JsonPathOperator,
  type ResultColumn,
  type ResultFilter,
  type ResultFilterType,
  type ResultRowView,
} from "./batch-evaluation-results.row-view.ts";
/** A column's filter form: read from the applied view, checked, and turned back into filters. */
import { parseJsonPath } from "./json-path.ts";

export type EvaluatorDraft = { outcome: string; min: string; max: string; label: string };

export type ColumnFilterDraft = {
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

export type DraftResult =
  | { ok: true; set: ResultFilter[]; clear: { column: ResultColumn; type: ResultFilterType }[] }
  | { ok: false; errors: DraftErrors };

const evaluatorColumn = (column: ResultColumn, evaluatorId: string): ResultColumn => ({
  kind: "evaluator",
  targetId: column.kind === "target" ? column.targetId : "",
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
    contains: findFilter(view, column, "contains")?.text ?? "",
    path: jsonPath?.path ?? "",
    operator: jsonPath?.operator ?? "exists",
    pathValue: jsonPath?.value ?? "",
    outcome: findFilter(view, column, "outcome")?.outcome ?? "",
    rating: (rating && findFilter(view, rating, "outcome")?.outcome) ?? "",
    evaluators: Object.fromEntries(
      evaluatorIds.map((id) => {
        const evaluator = evaluatorColumn(column, id);
        const score = findFilter(view, evaluator, "score");
        return [
          id,
          {
            outcome: findFilter(view, evaluator, "outcome")?.outcome ?? "",
            min: score?.min?.toString() ?? "",
            max: score?.max?.toString() ?? "",
            label: findFilter(view, evaluator, "label")?.label ?? "",
          },
        ];
      }),
    ),
  };
};

const scoreOf = (text: string): number | null | "invalid" => {
  if (text.trim() === "") return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : "invalid";
};

const evaluatorFilters = ({
  column,
  id,
  draft,
}: {
  column: ResultColumn;
  id: string;
  draft: EvaluatorDraft;
}): { set: ResultFilter[]; clear: ResultFilterType[]; error?: string } => {
  const evaluator = evaluatorColumn(column, id);
  const set: ResultFilter[] = [];
  const clear: ResultFilterType[] = [];
  if (draft.outcome) set.push({ column: evaluator, type: "outcome", outcome: draft.outcome });
  else clear.push("outcome");
  if (draft.label) set.push({ column: evaluator, type: "label", label: draft.label });
  else clear.push("label");
  const min = scoreOf(draft.min);
  const max = scoreOf(draft.max);
  if (min === "invalid" || max === "invalid") {
    return { set, clear, error: "Scores are numbers, for example 0.5" };
  }
  if (min !== null && max !== null && min > max) {
    return { set, clear, error: "The lowest score is above the highest" };
  }
  if (min === null && max === null) clear.push("score");
  else set.push({ column: evaluator, type: "score", min, max });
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

/** The filters a submitted form sets and clears, or why it cannot be applied. */
export const resolveDraft = ({
  column,
  draft,
}: {
  column: ResultColumn;
  draft: ColumnFilterDraft;
}): DraftResult => {
  const set: ResultFilter[] = [];
  const clear: { column: ResultColumn; type: ResultFilterType }[] = [];
  const errors: DraftErrors = {};

  if (draft.contains.trim()) set.push({ column, type: "contains", text: draft.contains });
  else clear.push({ column, type: "contains" });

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
    const result = evaluatorFilters({ column, id, draft: evaluatorDraft });
    set.push(...result.set);
    clear.push(...result.clear.map((type) => ({ column: evaluatorColumn(column, id), type })));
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
