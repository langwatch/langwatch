/**
 * Which langevals-run evaluators the upgrade moves onto a LangWatch engine (ADR-274).
 * @see modules/evaluator/specs/evaluator-move-to-engines.feature
 */
import {
  AVAILABLE_EVALUATORS,
  evaluatorOwnSettingsOf,
  isNativeEvaluatorType,
  isRetiredEvaluatorType,
  readRetiredEvaluator,
  type EvaluatorEngine,
  type EvaluatorEngineMoveLeftReason,
  type RetiredEvaluatorReading,
} from "@langwatch/evaluator-contract";

const PII_EVALUATOR_TYPE = "presidio/pii_detection";
const JUDGE_EVALUATOR_TYPES: ReadonlySet<string> = new Set([
  "langevals/llm_boolean",
  "langevals/llm_score",
  "langevals/llm_category",
]);
/** A parser or a string check: a model question in its place would judge differently. */
const NO_EXACT_ENGINE_TYPES: ReadonlySet<string> = new Set([
  "langevals/exact_match",
  "langevals/basic",
  "langevals/valid_format",
  "ragas/bleu_score",
  "ragas/rouge_score",
]);

/** What the move does with one evaluator type. */
type EngineMoveAction =
  | Readonly<{ kind: "judge" }>
  | Readonly<{ kind: "pii" }>
  | Readonly<{ kind: "left"; reason: EvaluatorEngineMoveLeftReason }>;

/** The move's plan for one evaluator: an action on the type its config names, or none. */
export type EngineMovePlan =
  | (EngineMoveAction & Readonly<{ evaluatorType: string }>)
  /** Becomes the judge its id and settings mean (ADR-286). */
  | (Extract<RetiredEvaluatorReading, { kind: "retired" }> & Readonly<{ evaluatorType: string }>)
  /** Nothing to move (native, code, workflow, query, unknown). */
  | Readonly<{ kind: "not_candidate" }>;

const left = (reason: EvaluatorEngineMoveLeftReason): EngineMoveAction => ({
  kind: "left",
  reason,
});

/** Whether langevals runs this type: a catalogue entry LangWatch does not run. */
function isCandidateType(evaluatorType: string): boolean {
  return (
    !isNativeEvaluatorType(evaluatorType) && Object.hasOwn(AVAILABLE_EVALUATORS, evaluatorType)
  );
}

function actionOf(evaluatorType: string): EngineMoveAction {
  if (JUDGE_EVALUATOR_TYPES.has(evaluatorType)) return { kind: "judge" };
  if (evaluatorType === PII_EVALUATOR_TYPE) return { kind: "pii" };
  if (NO_EXACT_ENGINE_TYPES.has(evaluatorType)) return left("no_exact_engine");
  if (evaluatorType.startsWith("ragas/")) return left("ragas_port_pending");
  if (evaluatorType.startsWith("azure/") || evaluatorType === "openai/moderation") {
    return left("billing_would_change");
  }
  return left("no_move_defined");
}

export function engineMovePlanOf({
  type,
  config,
  monitorParameters,
}: {
  type: string;
  config: unknown;
  /** The parameters of the monitors that run it; absent when the pass has not read them. */
  monitorParameters?: readonly unknown[] | undefined;
}): EngineMovePlan {
  const { evaluatorType } = recordOf(config);
  if (type !== "evaluator" || typeof evaluatorType !== "string") return { kind: "not_candidate" };
  if (isRetiredEvaluatorType(evaluatorType)) {
    return retiredPlanOf({ evaluatorType, config, monitorParameters });
  }
  if (!isCandidateType(evaluatorType)) return { kind: "not_candidate" };
  return { ...actionOf(evaluatorType), evaluatorType };
}

/** The judge a retired check's runs ask today: over its own settings, else its monitors'. */
function retiredPlanOf({
  evaluatorType,
  config,
  monitorParameters,
}: {
  evaluatorType: string;
  config: unknown;
  monitorParameters: readonly unknown[] | undefined;
}): EngineMovePlan {
  const own = evaluatorOwnSettingsOf(config);
  if (own.kind === "none" && monitorParameters === undefined) {
    return { ...left("settings_on_monitor"), evaluatorType };
  }
  const settings: readonly unknown[] =
    own.kind === "none" ? (monitorParameters ?? []) : [own.settings];
  const readings = new Map<string, Extract<RetiredEvaluatorReading, { kind: "retired" }>>();
  for (const each of settings.length === 0 ? [undefined] : settings) {
    const reading = readRetiredEvaluator({ evaluatorType, settings: each });
    if (reading.kind === "retired") readings.set(reading.prompt, reading);
  }
  const [reading, other] = readings.values();
  if (!reading) return { kind: "not_candidate" };
  return other
    ? { ...left("monitor_settings_differ"), evaluatorType }
    : { ...reading, evaluatorType };
}

function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** The history line a moved version carries. */
export function engineMoveCommitMessageOf(
  move: { kind: "judge"; engine: EvaluatorEngine } | { kind: "pii" } | { kind: "retired" },
): string {
  if (move.kind === "pii") return "Moved to the LangWatch PII model by the upgrade";
  if (move.kind === "retired") return "Moved to a decision model question by the upgrade";
  return move.engine.kind === "decision"
    ? "Moved to the decision model judge by the upgrade"
    : "Moved to LangWatch's LLM judge by the upgrade";
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

/** Whether two stored engines say the same, key order aside. */
export function sameStoredEngine(
  a: EvaluatorEngine | null | undefined,
  b: EvaluatorEngine | null | undefined,
): boolean {
  return JSON.stringify(canonical(a ?? null)) === JSON.stringify(canonical(b ?? null));
}
