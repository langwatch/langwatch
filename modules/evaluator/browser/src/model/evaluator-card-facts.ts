/**
 * What an evaluator's card says: its engine, what it judges and where it is used.
 * @see modules/evaluator/specs/evaluator-page.feature
 */
import {
  AVAILABLE_EVALUATORS,
  deriveEvaluatorEngine,
  judgeTextOf,
  PII_DETECTION_EVALUATOR,
  PLAIN_CHECK_TYPES,
  TOPIC_CLUSTERING_EVALUATOR_TYPE,
  type EvaluatorEngine,
  type EvaluatorEngineKind,
} from "@langwatch/evaluator-contract";

export type CardEngine = EvaluatorEngineKind | "pii" | "topics" | "workflow";

type CardEvaluator = Readonly<{ type: string; config: unknown; engine?: EvaluatorEngine | null }>;

const evaluatorTypeOf = (config: unknown): string | undefined => {
  const type = (config as { evaluatorType?: unknown } | null)?.evaluatorType;
  return typeof type === "string" ? type : undefined;
};

/** An evaluator saved before engines were recorded reads as the engine its type names. */
export function cardEngineOf({ type, config, engine }: CardEvaluator): CardEngine {
  if (type === "workflow") return "workflow";
  const evaluatorType = evaluatorTypeOf(config);
  if (evaluatorType === PII_DETECTION_EVALUATOR) return "pii";
  if (evaluatorType && PLAIN_CHECK_TYPES.has(evaluatorType)) return "query";
  if (evaluatorType === TOPIC_CLUSTERING_EVALUATOR_TYPE) return "topics";
  if (engine) return engine.kind;
  const derived = deriveEvaluatorEngine({ type, config, isDecisionModel: () => false });
  return derived.kind === "derived" ? derived.engine.kind : "specialised";
}

const firstLineOf = (text: string): string | undefined =>
  text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "");

/** The first line of a judge's prompt, else what the ready-made evaluator says it checks. */
export function judgesWhatOf({ config }: Pick<CardEvaluator, "config">): string | undefined {
  const settings = (config as { settings?: Record<string, unknown> } | null)?.settings;
  const asked = firstLineOf(judgeTextOf(settings));
  if (asked) return asked;
  const readyMade = Object.entries(AVAILABLE_EVALUATORS).find(
    ([type]) => type === evaluatorTypeOf(config),
  )?.[1];
  return firstLineOf(readyMade?.description ?? "");
}

export type EvaluatorUseCount = Readonly<{ kind: "online" | "guardrail"; label: string }>;

/** The online evaluations and guardrails that run an evaluator, one entry per kind. */
export function evaluatorUseCountsOf({
  monitors,
  evaluatorId,
}: {
  monitors: readonly { evaluatorId?: string | null; executionMode: string }[];
  evaluatorId: string;
}): EvaluatorUseCount[] {
  const own = monitors.filter((monitor) => monitor.evaluatorId === evaluatorId);
  const guardrails = own.filter(({ executionMode }) => executionMode === "AS_GUARDRAIL").length;
  const online = own.length - guardrails;
  const uses: EvaluatorUseCount[] = [];
  if (online > 0) {
    const label = online === 1 ? "Online evaluation" : `${online} online evaluations`;
    uses.push({ kind: "online", label });
  }
  if (guardrails > 0) {
    uses.push({
      kind: "guardrail",
      label: guardrails === 1 ? "Guardrail" : `${guardrails} guardrails`,
    });
  }
  return uses;
}
