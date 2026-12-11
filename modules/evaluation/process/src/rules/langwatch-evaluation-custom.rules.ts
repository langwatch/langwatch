/**
 * The older SDK event, `langwatch.evaluation.custom`, rewritten into the attributes of
 * `gen_ai.evaluation.result` so one parser reads both (ADR-231). The evaluation id stays the one
 * the older path gave: the sender's own, or an md5 of the trace and the payload.
 * @see modules/evaluation/specs/otel-evaluation-result.feature
 */
import { createHash } from "node:crypto";

import { type SdkEvaluation, sdkEvaluationSchema } from "@langwatch/trace-contract";

import { EVALUATION_RESULT_ATTRIBUTES as A } from "./otel-evaluation-result.rules.ts";

export const LANGWATCH_EVALUATION_CUSTOM_EVENT_NAME = "langwatch.evaluation.custom";

/** The attribute the older event carries its JSON payload in. */
export const LANGWATCH_EVALUATION_CUSTOM_PAYLOAD_KEY = "json_encoded_event";

/** The error class the convention names for an error it has no class for. */
const UNCLASSIFIED_ERROR_TYPE = "_OTHER";

function legacyEvaluationId({
  traceId,
  evaluation,
}: {
  traceId: string;
  evaluation: SdkEvaluation;
}): string {
  const hash = createHash("md5").update(JSON.stringify({ traceId, evaluation })).digest("hex");
  return `eval_md5_${hash}`;
}

/** The payload as the older path read it, or none when it is not JSON or names nothing. */
export function parseCustomEvaluationPayload(payload: string): SdkEvaluation | undefined {
  try {
    const result = sdkEvaluationSchema.safeParse(JSON.parse(payload));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

/** Every attribute whose value was given, as the flat strings an OTLP attribute map holds. */
function presentAttributes(
  entries: [string, string | number | boolean | null | undefined][],
): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const [key, value] of entries) {
    if (value !== null && value !== undefined) attributes[key] = String(value);
  }
  return attributes;
}

/** The canonical attributes of one older event's payload: one map, or none if unreadable. */
export function customEvaluationAttributes({
  traceId,
  payload,
}: {
  traceId: string;
  payload: string;
}): Record<string, string>[] {
  const evaluation = parseCustomEvaluationPayload(payload);
  if (!evaluation) return [];

  const attributes = presentAttributes([
    [A.name, evaluation.name],
    [A.scoreValue, evaluation.score],
    [A.scoreLabel, evaluation.label],
    [A.explanation, evaluation.details],
    [A.errorType, evaluation.error ? UNCLASSIFIED_ERROR_TYPE : null],
    [A.errorMessage, evaluation.error?.message],
    [A.evaluationId, evaluation.evaluation_id ?? legacyEvaluationId({ traceId, evaluation })],
    [A.evaluatorId, evaluation.evaluator_id],
    [A.type, evaluation.type],
    [A.status, evaluation.status],
    [A.passed, evaluation.passed],
    [A.isGuardrail, evaluation.is_guardrail],
    [A.costId, evaluation.cost_id],
    [A.errorStacktrace, evaluation.error?.stacktrace?.join("\n")],
  ]);
  return [attributes];
}
