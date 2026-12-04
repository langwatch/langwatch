/**
 * OpenTelemetry's GenAI evaluation event, `gen_ai.evaluation.result`, read as an evaluation.
 * The attributes are the whole of semantic conventions v1.38.0's event definition.
 * @see modules/evaluation/specs/otel-evaluation-result.feature
 */
import { createHash } from "node:crypto";

import type { ReportEvaluationCommandData } from "@langwatch/evaluation-contract";
import { z } from "zod";

export const OTEL_EVALUATION_RESULT_EVENT_NAME = "gen_ai.evaluation.result";

/** An absent or blank attribute is null. */
const textSchema = z
  .string()
  .default("")
  .transform((value) => (value.trim() === "" ? null : value));

/** A score that is not a finite number is null. */
const scoreSchema = textSchema.transform((text) =>
  text !== null && Number.isFinite(Number(text)) ? Number(text) : null,
);

/** Every attribute the convention defines, from the flat map `normalizeOtlpAttributeMap` gives. */
const resultAttributesSchema = z
  .object({
    "gen_ai.evaluation.name": textSchema,
    "gen_ai.evaluation.score.value": scoreSchema,
    "gen_ai.evaluation.score.label": textSchema,
    "gen_ai.evaluation.explanation": textSchema,
    "gen_ai.response.id": textSchema,
    "error.type": textSchema,
  })
  .transform((attributes) => ({
    name: attributes["gen_ai.evaluation.name"],
    score: attributes["gen_ai.evaluation.score.value"],
    label: attributes["gen_ai.evaluation.score.label"],
    explanation: attributes["gen_ai.evaluation.explanation"],
    responseId: attributes["gen_ai.response.id"],
    errorType: attributes["error.type"],
  }));

interface OtelEvaluationResult {
  tenantId: string;
  traceId: string;
  /** Empty when the sender named the trace alone. */
  spanId: string;
  /** What tells this result from another of the same name: the same on every delivery. */
  identity: string;
  /** The event's attributes, flattened by `normalizeOtlpAttributeMap`. */
  attributes: Readonly<Record<string, string>>;
  occurredAt: number;
  deriveEvaluatorId: (evaluationName: string) => string;
}

function evaluationIdOf(parts: {
  traceId: string;
  spanId: string;
  name: string;
  identity: string;
}): string {
  const { traceId, spanId, name, identity } = parts;
  const hash = createHash("sha256")
    .update(JSON.stringify({ traceId, spanId, name, identity }))
    .digest("hex");
  return `eval_otel_${hash.slice(0, 32)}`;
}

/** Whether the event carries the one attribute the convention requires. */
export function namesOtelEvaluation(attributes: Readonly<Record<string, string>>): boolean {
  return resultAttributesSchema.parse(attributes).name !== null;
}

/**
 * The report for one result, or none without the required name. A label's meaning is the
 * evaluator's own, so it never becomes a pass or a fail. An `error.type` is an errored run,
 * whose stray score or label is no verdict.
 */
export function otelEvaluationReports(result: OtelEvaluationResult): ReportEvaluationCommandData[] {
  const { tenantId, traceId, spanId, identity, occurredAt } = result;
  const { name, score, label, explanation, responseId, errorType } = resultAttributesSchema.parse(
    result.attributes,
  );
  if (name === null) return [];

  const verdict =
    errorType === null
      ? ({ status: "processed", score, label } as const)
      : ({ status: "error", score: null, label: null } as const);
  return [
    {
      tenantId,
      evaluationId: evaluationIdOf({ traceId, spanId, name, identity }),
      evaluatorId: result.deriveEvaluatorId(name),
      evaluatorType: "custom",
      evaluatorName: name,
      traceId,
      ...verdict,
      passed: null,
      details: explanation,
      inputs: responseId === null ? null : { "gen_ai.response.id": responseId },
      error: errorType,
      errorDetails: null,
      costId: null,
      occurredAt,
    },
  ];
}
