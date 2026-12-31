/**
 * The project's evaluators an online evaluation can run as they are, the tile a picked one shows
 * as, and where each is edited. Pure.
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
  engineHintOf,
  type EngineTile,
  engineTileOf,
  type JudgeDraft,
  type SavedEvaluator,
  savedKindOf,
} from "@langwatch/monitor-contract/draft";

import { type EngineBadgeKind, engineBadgeOf } from "./online-evaluation-results-words.ts";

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

export function canRunOnTraces({ config }: Pick<SavedEvaluatorRow, "config">): boolean {
  return !COMPARES_OUTPUTS.has(configuredTypeOf(config));
}

/** The evaluators the editor lists: the workflow ones, which have no other way in. */
export function workflowEvaluatorsOf<Row extends Pick<SavedEvaluatorRow, "type">>(
  rows: readonly Row[],
): Row[] {
  return rows.filter((row) => row.type === "workflow");
}

const TILES: Partial<Record<EngineBadgeKind, EngineTile>> = {
  llm_judge: "llm_judge",
  decision: "decision",
  code: "code",
  query: "exact_checks",
  pii: "pii",
  topics: "topics",
};

/** The tile a picked evaluator shows as: its engine's, or the last one, for one with no other. */
export function savedTileOf(saved: SavedEvaluator): EngineTile {
  const checkType = configuredTypeOf(saved.config);
  const badge = engineBadgeOf({ checkType, evaluator: saved });
  return (badge && TILES[badge.kind]) ?? "specialised";
}

/** The tile a judge shows as picked. */
export function shownTileOf({ engine, saved }: JudgeDraft): EngineTile | null {
  if (engine === "specialised" && saved) return savedTileOf(saved);
  return engine && engineTileOf(engine);
}

/** What the last tile is named and says on hover. */
export type SavedTile = Readonly<{
  kind: "workflow" | "specialised";
  label: string;
  hint: string;
}>;

const WORKFLOW_TILE: SavedTile = {
  kind: "workflow",
  label: "Workflow",
  hint: engineHintOf({ kind: "specialised" }),
};

/**
 * The last tile: workflow evaluators, where the project has one, or the ready-made check an older
 * evaluation runs. Undefined where there is neither, so a project without them never sees it.
 */
export function savedTileShownOf({
  judge,
  hasWorkflows,
}: {
  judge: JudgeDraft;
  hasWorkflows: boolean;
}): SavedTile | undefined {
  const { engine, saved } = judge;
  if (saved && saved.type !== "workflow" && savedTileOf(saved) === "specialised") {
    return { kind: "specialised", label: "Ready-made check", hint: savedKindOf(saved) };
  }
  const isPicking = engine === "specialised" && !saved;
  return hasWorkflows || isPicking || saved?.type === "workflow" ? WORKFLOW_TILE : undefined;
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
