/**
 * An evaluator the project already has, run as it is by an online evaluation: how the editor names
 * it, which evaluators it offers, the fields it still misses and where it is edited. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-saved-evaluator.feature
 */
import type { WireOf } from "@langwatch/api/web";
import {
  AVAILABLE_EVALUATORS,
  evaluatorTypeAliasOfVersion,
  hasEvaluatorPage,
  type EvaluatorWithFields,
} from "@langwatch/evaluator-contract";
import {
  COMPARISON_EVALUATOR_TYPE,
  LEGACY_PAIRWISE_EVALUATOR_TYPE,
} from "@langwatch/experiment-contract";

/** The parts of a saved evaluator the editor shows, tests and points an evaluation at. */
export type SavedEvaluator = Readonly<{
  id: string;
  name: string;
  type: string;
  config: unknown;
  engine?: unknown;
  workflowId?: string | null | undefined;
  /** The version read here: the latest for one picked, the one its label runs for one saved. */
  version?: number | null | undefined;
  /** What it reads; absent on the evaluator an evaluation already runs, which stays as saved. */
  fields?: readonly Readonly<{ identifier: string; optional?: boolean | undefined }>[] | undefined;
}>;

/** A row of the project's evaluators as the picker draws it. */
export type SavedEvaluatorRow = Pick<
  WireOf<EvaluatorWithFields>,
  "id" | "name" | "type" | "config" | "engine" | "workflowId" | "version" | "fields"
>;

export function savedEvaluatorOf(row: SavedEvaluatorRow): SavedEvaluator {
  const { id, name, type, config, engine, workflowId, version, fields } = row;
  return { id, name, type, config, engine, workflowId, version, fields };
}

function configuredTypeOf(config: unknown): string {
  const named = (config as { evaluatorType?: unknown } | null | undefined)?.evaluatorType;
  return typeof named === "string" ? named : "";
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

/** What kind of evaluator it is, in the name its type goes by. */
export function savedKindOf(saved: Pick<SavedEvaluator, "type" | "config">): string {
  if (saved.type === "workflow") return "Workflow";
  if (saved.type === "code") return "Code";
  const type = configuredTypeOf(saved.config);
  return AVAILABLE_EVALUATORS[type]?.name ?? (type || "Evaluator");
}

/** The check type an evaluation on this evaluator stores. */
export function savedCheckTypeOf(saved: SavedEvaluator): string {
  if (saved.type === "workflow") return "workflow";
  if (saved.type === "code") return `code/${saved.id}`;
  return configuredTypeOf(saved.config);
}

/** The type a test runs it as: `custom/<workflowId>` for a workflow evaluator. */
export function savedRunTypeOf(saved: SavedEvaluator): string {
  const { type, config, engine, workflowId } = saved;
  const alias = evaluatorTypeAliasOfVersion({
    type,
    config,
    engine,
    evaluatorId: saved.id,
    workflowId,
  });
  return alias.kind === "alias" ? alias.evaluatorType : savedCheckTypeOf(saved);
}

/** What the evaluator reads and the query does not give it, or undefined when it has all of it. */
export function missingFieldsIssueOf({
  saved,
  variables,
}: {
  saved: SavedEvaluator;
  variables: readonly string[];
}): string | undefined {
  const fields = saved.fields ?? [];
  const missing = fields.filter(
    ({ identifier, optional }) => !optional && !variables.includes(identifier),
  );
  if (missing.length > 0) {
    const names = missing.map(({ identifier }) => identifier).join(", ");
    const it = missing.length === 1 ? "it" : "them";
    return `${saved.name} reads ${names}, which the query does not select. Add ${it} in What to evaluate.`;
  }
  if (fields.length === 0 || fields.some(({ identifier }) => variables.includes(identifier))) {
    return undefined;
  }
  const names = fields.map(({ identifier }) => identifier).join(", ");
  return `${saved.name} reads ${names}, and the query selects none. Add one in What to evaluate.`;
}

/** Where a saved evaluator is edited: a workflow in Studio, others on their page or in the drawer. */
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
