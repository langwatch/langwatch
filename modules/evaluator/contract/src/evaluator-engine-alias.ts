/**
 * The engine and the legacy `evaluatorType` alias, derived from each other both ways.
 * @see dev/docs/adr/234-evaluator-engine-union.md
 */
import { CODE_EVALUATOR_CHECK_PREFIX, isCodeEvaluatorCheckType } from "./code-evaluator.ts";
import {
  decisionAsksOf,
  evaluatorEngineSchema,
  isJudgeEngine,
  judgeAnswersOf,
  keptFailOnOf,
  type EvaluatorEngine,
  type EvaluatorJudgeEngine,
  type EvaluatorJudgeResultType,
  QUERY_EVALUATOR_TYPE,
  queryEngineOfSettings,
  TOPIC_CLUSTERING_EVALUATOR_TYPE,
} from "./evaluator-engine.ts";
import { AVAILABLE_EVALUATORS, findEvaluatorDefinitions } from "./evaluators.ts";

const JUDGE_TYPE_BY_RESULT: Readonly<Record<EvaluatorJudgeResultType, string>> = {
  pass_fail: "langevals/llm_boolean",
  score: "langevals/llm_score",
  category: "langevals/llm_category",
};

const JUDGE_RESULT_BY_TYPE: Readonly<Record<string, EvaluatorJudgeResultType>> = Object.fromEntries(
  Object.entries(JUDGE_TYPE_BY_RESULT).map(([resultType, type]) => [type, resultType]),
) as Record<string, EvaluatorJudgeResultType>;

/** The legacy fields an evaluator version holds, which the engine is derived from. */
export type EvaluatorLegacyFields = {
  type: string;
  config: unknown;
  workflowId?: string | null | undefined;
};

export type EvaluatorEngineDerivation =
  | { kind: "derived"; engine: EvaluatorEngine }
  | { kind: "unknown_evaluator_type"; evaluatorType: string | null };

function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * The settings a judge config runs: nested settings win, else the top level of the config. An
 * unset category list reads the catalogue default, as the judge itself does (ADR-238).
 */
export function judgeSettingsOfConfig({
  resultType,
  config,
}: {
  resultType: EvaluatorJudgeResultType;
  config: unknown;
}): Record<string, unknown> {
  const fields = recordOf(config);
  const nested = recordOf(fields.settings);
  const settings = Object.keys(nested).length > 0 ? nested : fields;
  if (resultType !== "category" || Array.isArray(settings.categories)) return settings;
  const catalogue = AVAILABLE_EVALUATORS["langevals/llm_category"]?.settings as
    | Record<string, { default?: unknown }>
    | undefined;
  return { ...settings, categories: catalogue?.categories?.default ?? [] };
}

/** The settings a config runs: nested settings win, else the saved top-level fields. */
function runSettingsOf(fields: Record<string, unknown>): Record<string, unknown> {
  const nested = recordOf(fields.settings);
  return Object.keys(nested).length > 0 ? nested : fields;
}

/** The setting names that name a model a built-in evaluator calls and pays for. */
const MODEL_SETTINGS = ["model", "embeddings_model"] as const;

/** The models a saved evaluator calls, as its config names them; empty for code and workflows. */
export function evaluatorModelsOf({ type, config }: EvaluatorLegacyFields): string[] {
  if (type !== "evaluator") return [];
  const settings = runSettingsOf(recordOf(config));
  const models = MODEL_SETTINGS.map((name) => settings[name]).filter(
    (model): model is string => typeof model === "string" && model.length > 0,
  );
  return [...new Set(models)];
}

/**
 * The engine an evaluator's legacy fields name. An LLM judge whose model is a decision model is
 * the decision engine; the caller says which models are (the model-provider catalogue owns it).
 */
export function deriveEvaluatorEngine({
  type,
  config,
  isDecisionModel,
}: EvaluatorLegacyFields & {
  isDecisionModel: (model: string) => boolean;
}): EvaluatorEngineDerivation {
  if (type === "code") return { kind: "derived", engine: { kind: "code", source: "inline" } };
  if (type === "workflow") return { kind: "derived", engine: { kind: "code", source: "workflow" } };
  const fields = recordOf(config);
  const evaluatorType = typeof fields.evaluatorType === "string" ? fields.evaluatorType : null;
  if (type === "evaluator" && evaluatorType === QUERY_EVALUATOR_TYPE) {
    return { kind: "derived", engine: queryEngineOfSettings(fields.settings) };
  }
  if (type === "evaluator" && evaluatorType === TOPIC_CLUSTERING_EVALUATOR_TYPE) {
    return { kind: "derived", engine: { kind: "specialised", evaluatorType } };
  }
  if (
    type !== "evaluator" ||
    !evaluatorType ||
    findEvaluatorDefinitions(evaluatorType).length === 0
  ) {
    return { kind: "unknown_evaluator_type", evaluatorType };
  }
  const resultType = Object.hasOwn(JUDGE_RESULT_BY_TYPE, evaluatorType)
    ? JUDGE_RESULT_BY_TYPE[evaluatorType]
    : undefined;
  if (!resultType) return { kind: "derived", engine: { kind: "specialised", evaluatorType } };
  const model = runSettingsOf(fields).model;
  const decision = typeof model === "string" && isDecisionModel(model);

  return { kind: "derived", engine: { kind: decision ? "decision" : "llm_judge", resultType } };
}

/**
 * A judge engine as a run with these effective settings dispatches it: a decision model is the
 * decision engine, any other model the LLM judge. Other engines are returned as they are.
 */
export function judgeEngineOnSettings({
  engine,
  settings,
  isDecisionModel,
}: {
  engine: EvaluatorEngine;
  settings: Record<string, unknown> | null | undefined;
  isDecisionModel: (model: string) => boolean;
}): EvaluatorEngine {
  if (!isJudgeEngine(engine)) return engine;
  const model = settings?.model;
  const decision = typeof model === "string" && isDecisionModel(model);

  return judgeEngineAs({ engine, kind: decision ? "decision" : "llm_judge" });
}

/**
 * A judge engine moved to the other judge kind, keeping its result type and failing answers; only
 * the decision kind keeps its extra questions and reason codes (ADR-240).
 */
function judgeEngineAs({
  engine,
  kind,
}: {
  engine: EvaluatorJudgeEngine;
  kind: EvaluatorJudgeEngine["kind"];
}): EvaluatorJudgeEngine {
  const failOn = engine.failOn === undefined ? {} : { failOn: engine.failOn };
  if (kind === "llm_judge") return { kind, resultType: engine.resultType, ...failOn };
  return { kind, resultType: engine.resultType, ...failOn, ...decisionAsksOf(engine) };
}

/** The legacy `evaluatorType` a caller reads: one alias, or none and why. */
export type EvaluatorTypeAlias =
  | { kind: "alias"; evaluatorType: string }
  /** The engine has no legacy type yet (agent), or its alias needs an id not given. */
  | { kind: "no_alias" };

const NO_ALIAS: EvaluatorTypeAlias = { kind: "no_alias" };
const aliasOf = (evaluatorType: string): EvaluatorTypeAlias => ({ kind: "alias", evaluatorType });

/** The legacy `evaluatorType` alias of an engine, as REST, the SDKs and MCP name it. */
export function evaluatorTypeAliasOfEngine({
  engine,
  evaluatorId,
  workflowId,
}: {
  engine: EvaluatorEngine;
  evaluatorId?: string | null | undefined;
  workflowId?: string | null | undefined;
}): EvaluatorTypeAlias {
  switch (engine.kind) {
    case "llm_judge":
    case "decision":
      return aliasOf(JUDGE_TYPE_BY_RESULT[engine.resultType]);
    case "specialised":
      return aliasOf(engine.evaluatorType);
    case "code":
      if (engine.source === "workflow")
        return workflowId ? aliasOf(`custom/${workflowId}`) : NO_ALIAS;
      return evaluatorId ? aliasOf(`${CODE_EVALUATOR_CHECK_PREFIX}${evaluatorId}`) : NO_ALIAS;
    case "query":
      return aliasOf(QUERY_EVALUATOR_TYPE);
    case "agent":
      return NO_ALIAS;
  }
}

/** A stored engine, or null when the column is empty or holds a shape this release cannot read. */
export function parseStoredEvaluatorEngine(stored: unknown): EvaluatorEngine | null {
  const parsed = evaluatorEngineSchema.safeParse(stored);
  return parsed.success ? parsed.data : null;
}

function sameEngine(a: EvaluatorEngine, b: EvaluatorEngine): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The engine read when a stored one differs from the derived one: a stored judge whose result
 * the legacy fields still name keeps the failing answers it can still give, which no legacy field
 * holds (ADR-238), under the kind they derive; anything else stored is stale.
 */
function engineReadOver({
  stored,
  derived,
  config,
}: {
  stored: EvaluatorEngine;
  derived: EvaluatorEngine;
  config: unknown;
}): EvaluatorEngine {
  if (!isJudgeEngine(stored) || !isJudgeEngine(derived)) return derived;
  if (stored.resultType !== derived.resultType) return derived;
  const { resultType } = derived;
  const settings = judgeSettingsOfConfig({ resultType, config });
  const answers = judgeAnswersOf({ resultType, settings });
  const failOn = keptFailOnOf({ failOn: stored.failOn ?? [], answers });
  const kept = failOn.length > 0 ? { kind: derived.kind, resultType, failOn } : derived;
  if (kept.kind !== "decision") return kept;
  return { ...kept, ...decisionAsksOf(stored) };
}

/** The engine a version runs, or none when its legacy type is unknown and none is stored. */
export type EvaluatorEngineReading =
  | { kind: "engine"; engine: EvaluatorEngine }
  | { kind: "unknown_evaluator_type"; evaluatorType: string | null };

/**
 * The engine an evaluator version runs. While a previous release can still write the legacy
 * fields without the engine, those fields win: a stored engine they no longer name is stale.
 * A version with no stored engine reads the derived one.
 */
export function readEvaluatorEngine({
  engine,
  isDecisionModel,
  ...legacy
}: EvaluatorLegacyFields & {
  engine?: unknown;
  isDecisionModel: (model: string) => boolean;
}): EvaluatorEngineReading {
  const stored = parseStoredEvaluatorEngine(engine);
  const derived = deriveEvaluatorEngine({ ...legacy, isDecisionModel });
  if (derived.kind === "unknown_evaluator_type") {
    return stored ? { kind: "engine", engine: stored } : derived;
  }
  if (stored && sameEngine(stored, derived.engine)) return { kind: "engine", engine: stored };
  if (!stored) return { kind: "engine", engine: derived.engine };
  const read = engineReadOver({ stored, derived: derived.engine, config: legacy.config });
  return { kind: "engine", engine: read };
}

/**
 * Whether an evaluator version runs the deterministic query engine (ADR-247): the one rule the
 * run and the monitor save both decide it by.
 */
export function evaluatorRunsQueryEngine(
  version: EvaluatorLegacyFields & { engine?: unknown },
): boolean {
  const reading = readEvaluatorEngine({ ...version, isDecisionModel: () => false });
  return reading.kind === "engine" && reading.engine.kind === "query";
}

/** Whether an evaluator version runs topic clustering, which only a batch window runs (ADR-262). */
export function evaluatorRunsTopicClustering(
  version: EvaluatorLegacyFields & { engine?: unknown },
): boolean {
  const reading = readEvaluatorEngine({ ...version, isDecisionModel: () => false });
  return (
    reading.kind === "engine" &&
    reading.engine.kind === "specialised" &&
    reading.engine.evaluatorType === TOPIC_CLUSTERING_EVALUATOR_TYPE
  );
}

/**
 * The `evaluatorType` a version runs as: the legacy name on its config when it has one, else
 * the alias of its engine (stored, or derived for code and workflow evaluators).
 */
export function evaluatorTypeAliasOfVersion({
  type,
  config,
  engine,
  evaluatorId,
  workflowId,
}: EvaluatorLegacyFields & {
  engine?: unknown;
  evaluatorId?: string | null | undefined;
}): EvaluatorTypeAlias {
  const named = recordOf(config).evaluatorType;
  if (typeof named === "string" && named.length > 0) return aliasOf(named);
  // The alias names no model, so the decision split does not matter here.
  const read = readEvaluatorEngine({ type, config, engine, isDecisionModel: () => false });
  if (read.kind !== "engine") return NO_ALIAS;
  return evaluatorTypeAliasOfEngine({ engine: read.engine, evaluatorId, workflowId });
}

/** Whether a judge fails on what it fails on with none named: a pass/fail judge on `false`. */
export function isDefaultFailOn({
  resultType,
  failOn,
}: Pick<EvaluatorJudgeEngine, "resultType" | "failOn">): boolean {
  return resultType === "pass_fail" && failOn?.length === 1 && failOn[0] === "false";
}

/** The engine without what a save leaves out: the default failing answers and empty lists. */
function engineAsSaved(engine: EvaluatorEngine): EvaluatorEngine {
  if (!isJudgeEngine(engine)) return engine;
  const { failOn, ...judge } = judgeEngineAs({ engine, kind: engine.kind });
  return failOn?.length && !isDefaultFailOn(engine) ? { ...judge, failOn } : judge;
}

/** A judge as a draft or a stored evaluator names it; `code` is an inline program's config. */
export type NamedJudge = Readonly<{
  evaluatorType: string;
  settings?: unknown;
  engine?: unknown;
  code?: unknown;
}>;

/**
 * A judge as a save writes it, so a draft and the evaluator saved from it compare equal. Inline
 * code is its program: its evaluator has an id only once it is saved.
 */
export function judgeAsSaved({
  evaluatorType,
  settings,
  engine,
  code,
  isDecisionModel,
}: NamedJudge & { isDecisionModel: (model: string) => boolean }): NamedJudge {
  if (isCodeEvaluatorCheckType(evaluatorType) && code !== undefined) {
    return { evaluatorType: CODE_EVALUATOR_CHECK_PREFIX, code };
  }
  const config = { evaluatorType, settings: recordOf(settings) };
  const read = readEvaluatorEngine({ type: "evaluator", config, engine, isDecisionModel });
  // A workflow or code evaluator without its program is named by its id alone.
  const runs = read.kind === "engine" && read.engine.kind !== "code" ? read.engine : null;
  return { ...config, engine: runs && engineAsSaved(runs) };
}

/** Whether a version's results have failing answers to apply, and the judge engine naming them. */
export type EvaluatorVerdictReading =
  | { kind: "fails_on_answers"; engine: EvaluatorJudgeEngine }
  | { kind: "no_failing_answers" };

/**
 * The judge engine whose failing answers decide `passed` for a version's results (ADR-238). The
 * judge kind does not change the answers, so no model is read.
 */
export function readVerdictEngine(
  version: EvaluatorLegacyFields & { engine?: unknown },
): EvaluatorVerdictReading {
  const read = readEvaluatorEngine({ ...version, isDecisionModel: () => false });
  if (read.kind !== "engine" || !isJudgeEngine(read.engine) || !read.engine.failOn?.length) {
    return { kind: "no_failing_answers" };
  }
  return { kind: "fails_on_answers", engine: read.engine };
}

/**
 * Built-in checks that follow fixed rules (string matching, formats, n-gram overlap) and call no
 * model. They keep the specialised engine that dispatches them; only how they read changes.
 */
export const RULE_BASED_EVALUATOR_TYPES: ReadonlySet<string> = new Set([
  "langevals/basic",
  "langevals/competitor_blocklist",
  "langevals/exact_match",
  "langevals/valid_format",
  "ragas/bleu_score",
  "ragas/rouge_score",
  "ragas/context_f1",
  "ragas/context_precision",
  "ragas/context_recall",
]);

/** Whether an engine runs code rather than a model: code engines and rule-based built-in checks. */
export function engineRunsCode(engine: EvaluatorEngine): boolean {
  if (engine.kind === "code") return true;
  return engine.kind === "specialised" && RULE_BASED_EVALUATOR_TYPES.has(engine.evaluatorType);
}
