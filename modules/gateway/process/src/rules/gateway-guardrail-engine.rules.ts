/**
 * Whether an evaluator version may hold a request open: decision models, specialised models and
 * code may, anything that waits on a language model or a query may not (ADR-281).
 */
import {
  AVAILABLE_EVALUATORS,
  type Evaluator,
  type EvaluatorEngine,
  type EvaluatorField,
  readEvaluatorEngine,
  takesProjectModel,
} from "@langwatch/evaluator-contract";
import type { GatewayGuardrailField, GatewayGuardrailRefusal } from "@langwatch/gateway-contract";
import { isDecisionModelId } from "@langwatch/model-provider-contract";

/** The parts of a call a built-in evaluator can be given. */
const CALL_FIELDS: ReadonlySet<string> = new Set(["input", "output"]);

export type GuardrailEngineReading = {
  engineKind: EvaluatorEngine["kind"] | null;
  refusal: GatewayGuardrailRefusal | null;
};

type Refusal = Pick<GuardrailEngineReading, "refusal">;

function specialisedRefusal(evaluatorType: string): Refusal {
  const definition = Object.hasOwn(AVAILABLE_EVALUATORS, evaluatorType)
    ? AVAILABLE_EVALUATORS[evaluatorType]
    : undefined;
  if (!definition?.isGuardrail) return { refusal: "not_a_guardrail" };
  const settings: Record<string, { default: unknown } | undefined> = definition.settings;
  // A fixed model, such as moderation's own, is not a language model the project picks.
  const model = settings.model;
  const callsModel = !!model && takesProjectModel({ default: model.default });
  return { refusal: callsModel ? "calls_language_model" : null };
}

function engineRefusal(engine: EvaluatorEngine): Refusal {
  switch (engine.kind) {
    case "decision":
    case "code":
      return { refusal: null };
    case "specialised":
      return specialisedRefusal(engine.evaluatorType);
    case "query":
      return { refusal: "deterministic" };
    case "llm_judge":
      return { refusal: "llm_judge" };
    case "agent":
      return { refusal: "agent" };
  }
}

export function guardrailEngineOf(
  evaluator: Pick<Evaluator, "type" | "config" | "engine" | "workflowId">,
): GuardrailEngineReading {
  const reading = readEvaluatorEngine({ ...evaluator, isDecisionModel: isDecisionModelId });
  if (reading.kind !== "engine") return { engineKind: null, refusal: "unknown_engine" };
  return { engineKind: reading.engine.kind, ...engineRefusal(reading.engine) };
}

/** The variables a call can fill: any a program declares, only input and output on a built-in. */
export function guardrailFieldsOf({
  type,
  fields,
}: {
  type: Evaluator["type"];
  fields: readonly EvaluatorField[];
}): GatewayGuardrailField[] {
  return fields
    .filter(({ identifier }) => type !== "evaluator" || CALL_FIELDS.has(identifier))
    .map(({ identifier, optional }) => ({ name: identifier, isOptional: optional === true }));
}
