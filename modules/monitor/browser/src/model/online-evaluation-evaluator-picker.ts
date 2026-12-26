/**
 * The project's evaluators as the editor's picker lists them, the ones it offers and where each is
 * edited. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-saved-evaluator.feature
 */
import type { WireOf } from "@langwatch/api/web";
import { hasEvaluatorPage, type EvaluatorWithFields } from "@langwatch/evaluator-contract";
import {
  COMPARISON_EVALUATOR_TYPE,
  LEGACY_PAIRWISE_EVALUATOR_TYPE,
} from "@langwatch/experiment-contract";

import {
  configuredTypeOf,
  savedKindOf,
  type SavedEvaluator,
} from "./online-evaluation-saved-evaluator.ts";

/** A row of the project's evaluators as the picker draws it. */
export type SavedEvaluatorRow = Pick<
  WireOf<EvaluatorWithFields>,
  "id" | "name" | "type" | "config" | "engine" | "workflowId" | "version" | "fields"
>;

export function savedEvaluatorOf(row: SavedEvaluatorRow): SavedEvaluator {
  const { id, name, type, config, engine, workflowId, version, fields } = row;
  return { id, name, type, config, engine, workflowId, version, fields };
}

/** Evaluators that compare two outputs, which one trace does not have. */
const COMPARES_OUTPUTS: ReadonlySet<string> = new Set([
  COMPARISON_EVALUATOR_TYPE,
  LEGACY_PAIRWISE_EVALUATOR_TYPE,
]);

/** The evaluators an online evaluation can run that hold the words searched for. */
export function offeredEvaluatorsOf<Row extends SavedEvaluatorRow>({
  rows,
  search,
}: {
  rows: readonly Row[];
  search: string;
}): Row[] {
  const words = search.trim().toLowerCase();
  return rows.filter(
    (row) =>
      !COMPARES_OUTPUTS.has(configuredTypeOf(row.config)) &&
      `${row.name} ${savedKindOf(row)}`.toLowerCase().includes(words),
  );
}

/** Where a saved evaluator is edited: a workflow in Studio, others on their page or drawer. */
export function savedEvaluatorHref({
  projectSlug,
  saved,
}: {
  projectSlug: string;
  saved: Pick<SavedEvaluator, "id" | "type" | "config" | "workflowId">;
}): string {
  if (saved.type === "workflow" && saved.workflowId) {
    return `/${projectSlug}/studio/${saved.workflowId}`;
  }
  if (hasEvaluatorPage(saved)) return `/${projectSlug}/evaluators/${saved.id}`;
  return `/${projectSlug}/evaluators?drawer.open=evaluatorEditor&drawer.evaluatorId=${saved.id}`;
}
