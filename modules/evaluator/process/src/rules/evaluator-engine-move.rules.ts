/**
 * Which langevals-run evaluators the upgrade moves onto a LangWatch engine (ADR-274).
 * @see modules/evaluator/specs/evaluator-move-to-engines.feature
 */
import {
  AVAILABLE_EVALUATORS,
  isNativeEvaluatorType,
  type EvaluatorEngine,
  type EvaluatorEngineMoveLeftReason,
} from "@langwatch/evaluator-contract";

const PII_EVALUATOR_TYPE = "presidio/pii_detection";
const JUDGE_EVALUATOR_TYPES: ReadonlySet<string> = new Set([
  "langevals/llm_boolean",
  "langevals/llm_score",
  "langevals/llm_category",
]);
/**
 * A parser, a string check, or language detection (which skips short or unclear texts): a model
 * question in its place would judge differently.
 */
const NO_EXACT_ENGINE_TYPES: ReadonlySet<string> = new Set([
  "lingua/language_detection",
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
  /** Not run by langevals (native, code, workflow, query, topic clustering, unknown). */
  | Readonly<{ kind: "not_candidate" }>;

const left = (reason: EvaluatorEngineMoveLeftReason): EngineMoveAction => ({
  kind: "left",
  reason,
});

/** Whether langevals runs this type today: a generated catalogue entry, never a native one. */
function isLangevalsType(evaluatorType: string): boolean {
  return (
    Object.hasOwn(AVAILABLE_EVALUATORS, evaluatorType) && !isNativeEvaluatorType(evaluatorType)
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
}: {
  type: string;
  config: unknown;
}): EngineMovePlan {
  const evaluatorType = recordOf(config).evaluatorType;
  if (type !== "evaluator" || typeof evaluatorType !== "string") return { kind: "not_candidate" };
  if (!isLangevalsType(evaluatorType)) return { kind: "not_candidate" };
  return { ...actionOf(evaluatorType), evaluatorType };
}

function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** The history line a moved version carries. */
export function engineMoveCommitMessageOf(
  move: { kind: "judge"; engine: EvaluatorEngine } | { kind: "pii" },
): string {
  if (move.kind === "pii") return "Moved to the LangWatch PII model by the upgrade";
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
