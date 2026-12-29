/**
 * An evaluator the project already has, run as it is by an online evaluation: how the editor names
 * it, what an evaluation on it stores and the fields it still misses. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-saved-evaluator.feature
 */
import {
  evaluatorTypeAliasOfVersion,
  findEvaluatorDefinitions,
} from "@langwatch/evaluator-contract";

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

/** The type its config names, or empty for one that names none. */
export function configuredTypeOf(config: unknown): string {
  const named = (config as { evaluatorType?: unknown } | null | undefined)?.evaluatorType;
  return typeof named === "string" ? named : "";
}

/** What kind of evaluator it is, in the name its type goes by. */
export function savedKindOf(saved: Pick<SavedEvaluator, "type" | "config">): string {
  if (saved.type === "workflow") return "Workflow";
  if (saved.type === "code") return "Code";
  const type = configuredTypeOf(saved.config);
  return findEvaluatorDefinitions(type)[0]?.name ?? (type || "Evaluator");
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
export function describeMissingFields({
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
