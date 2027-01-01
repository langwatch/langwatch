/**
 * The engine and the legacy `evaluatorType` alias, derived from each other both ways.
 * @see dev/docs/adr/234-evaluator-engine-union.md
 */
import { CODE_EVALUATOR_CHECK_PREFIX } from "./code-evaluator.ts";
import {
  AGENT_JUDGE_EVALUATOR_TYPE,
  AGENT_JUDGE_MAX_STEPS,
  agentEngineOfSettings,
  decisionAsksOf,
  evaluatorEngineSchema,
  isJudgeEngine,
  isVerdictEngine,
  judgeAnswersOf,
  keptFailOnOf,
  keptJudgeExamplesOf,
  type EvaluatorEngine,
  type EvaluatorJudgeEngine,
  type EvaluatorJudgeResultType,
  type EvaluatorVerdictEngine,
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

/** The most tokens of text a judge reads when neither its settings nor the catalogue name any. */
const UNSET_TEXT_LIMIT = 128_000;

/** The text limit of an evaluator whose settings leave `max_tokens` out: the catalogue's own. */
function unsetTextLimitOf(evaluatorType: unknown): number {
  const [definition] =
    typeof evaluatorType === "string" ? findEvaluatorDefinitions(evaluatorType) : [];
  const settings: Readonly<Record<string, { default?: unknown }>> = definition?.settings ?? {};
  const limit = settings.max_tokens?.default;
  return typeof limit === "number" ? limit : UNSET_TEXT_LIMIT;
}

/** The settings of an evaluator that decide what one run of it can cost. */
export type EvaluatorPaidSettings = Readonly<{
  /** The model that judges; empty when the settings name none. */
  model: string;
  embeddingsModel: string;
  /** The most tokens of text the judge reads. */
  textLimit: number;
  /** The most model calls one run can make. */
  mostCalls: number;
}>;

/** What a saved evaluator pays for on each run, as its config says it. */
export function evaluatorPaidSettingsOf({
  type,
  config,
}: EvaluatorLegacyFields): EvaluatorPaidSettings {
  const fields = type === "evaluator" ? recordOf(config) : {};
  const { model, embeddings_model, max_tokens } = runSettingsOf(fields);
  const isLimit = typeof max_tokens === "number" && Number.isFinite(max_tokens) && max_tokens > 0;
  return {
    model: typeof model === "string" ? model : "",
    embeddingsModel: typeof embeddings_model === "string" ? embeddings_model : "",
    textLimit: isLimit ? max_tokens : unsetTextLimitOf(fields.evaluatorType),
    mostCalls: fields.evaluatorType === AGENT_JUDGE_EVALUATOR_TYPE ? AGENT_JUDGE_MAX_STEPS : 1,
  };
}

/** Each way new settings can cost more, as a card names it; `label` is the deploy label moved. */
export function paidSettingsChangeWords({
  from,
  to,
  label,
}: {
  from: EvaluatorPaidSettings;
  to: EvaluatorPaidSettings;
  label?: string;
}): string[] {
  const of = label === undefined ? "" : ` of ${label}`;
  const models = [
    ["the judge model", from.model, to.model],
    ["the embeddings model", from.embeddingsModel, to.embeddingsModel],
  ] as const;
  const tokens = (limit: number) => limit.toLocaleString("en-US");
  return [
    ...models.flatMap(([what, before, after]) =>
      before === after
        ? []
        : [`change ${what}${of} from ${modelName(before)} to ${modelName(after)}`],
    ),
    ...(to.textLimit <= from.textLimit
      ? []
      : [
          `raise the text limit of the judge${of} from ${tokens(from.textLimit)} to ` +
            `${tokens(to.textLimit)} tokens`,
        ]),
    ...(to.mostCalls <= from.mostCalls
      ? []
      : [
          `let the judge${of} make up to ${to.mostCalls} model calls a run instead of ${from.mostCalls}`,
        ]),
  ];
}

function modelName(model: string): string {
  return model || "the default model";
}

/** Whether an evaluator runs the model at a label; an unknown label, or none, runs the latest. */
export function runsModelAtLabel({
  use,
  label,
}: {
  use: Readonly<{ isLatest: boolean; labels: readonly string[]; otherLabels: readonly string[] }>;
  label: string | null;
}): boolean {
  if (label !== null && use.labels.includes(label)) return true;
  return use.isLatest && (label === null || !use.otherLabels.includes(label));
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
  if (type === "evaluator" && evaluatorType === AGENT_JUDGE_EVALUATOR_TYPE) {
    return { kind: "derived", engine: agentEngineOfSettings(runSettingsOf(fields)) };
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
 * A judge engine moved to the other judge kind, keeping its result type, failing answers and
 * examples; only the decision kind keeps its extra questions and reason codes (ADR-240).
 */
function judgeEngineAs({
  engine,
  kind,
}: {
  engine: EvaluatorJudgeEngine;
  kind: EvaluatorJudgeEngine["kind"];
}): EvaluatorJudgeEngine {
  const kept = {
    resultType: engine.resultType,
    ...(engine.failOn === undefined ? {} : { failOn: engine.failOn }),
    ...(engine.examples === undefined ? {} : { examples: engine.examples }),
  };
  if (kind === "llm_judge") return { kind, ...kept };
  return { kind, ...kept, ...decisionAsksOf(engine) };
}

/** The legacy `evaluatorType` a caller reads: one alias, or none and why. */
export type EvaluatorTypeAlias =
  | { kind: "alias"; evaluatorType: string }
  /** The engine's alias needs an id not given. */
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
      return aliasOf(AGENT_JUDGE_EVALUATOR_TYPE);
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
 * the legacy fields still name keeps the failing answers (ADR-238) and examples (ADR-283) it can
 * still give, which no legacy field holds, under the kind they derive; the rest is stale.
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
  if (!isVerdictEngine(stored) || !isVerdictEngine(derived)) return derived;
  if (stored.resultType !== derived.resultType) return derived;
  if ((stored.kind === "agent") !== (derived.kind === "agent")) return derived;
  const { resultType } = derived;
  const settings = judgeSettingsOfConfig({ resultType, config });
  const answers = judgeAnswersOf({ resultType, settings });
  const failOn = keptFailOnOf({ failOn: stored.failOn ?? [], answers });
  const marked = failOn.length > 0 ? { failOn } : {};
  if (derived.kind === "agent" || stored.kind === "agent") return { ...derived, ...marked };
  const kept = {
    ...derived,
    ...marked,
    ...keptJudgeExamplesOf({ examples: stored.examples, resultType, settings }),
  };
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

/**
 * Whether an evaluator version runs the agent judge, which works for up to a minute and so never
 * answers a live request (ADR-293).
 */
export function evaluatorRunsAgentJudge(
  version: EvaluatorLegacyFields & { engine?: unknown },
): boolean {
  const reading = readEvaluatorEngine({ ...version, isDecisionModel: () => false });
  return reading.kind === "engine" && reading.engine.kind === "agent";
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

/** Whether a version's results have failing answers to apply, and the judge engine naming them. */
export type EvaluatorVerdictReading =
  | { kind: "fails_on_answers"; engine: EvaluatorVerdictEngine }
  | { kind: "no_failing_answers" };

/**
 * The judge engine whose failing answers decide `passed` for a version's results (ADR-238). The
 * judge kind does not change the answers, so no model is read.
 */
export function readVerdictEngine(
  version: EvaluatorLegacyFields & { engine?: unknown },
): EvaluatorVerdictReading {
  const read = readEvaluatorEngine({ ...version, isDecisionModel: () => false });
  if (read.kind !== "engine" || !isVerdictEngine(read.engine) || !read.engine.failOn?.length) {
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
  "ragas/context_f1",
  "ragas/context_precision",
  "ragas/context_recall",
]);

/** Whether an engine runs code rather than a model: code engines and rule-based built-in checks. */
export function engineRunsCode(engine: EvaluatorEngine): boolean {
  if (engine.kind === "code") return true;
  return engine.kind === "specialised" && RULE_BASED_EVALUATOR_TYPES.has(engine.evaluatorType);
}
