/*
  Manual evaluation recording: OpenTelemetry's `gen_ai.evaluation.result` span
  event with LangWatch's `langwatch.evaluation.*` extension, the same event
  and attributes the Python and Go SDKs send.
*/

import { type Attributes, type Span } from "@opentelemetry/api";
import { generate as generateKsuid } from "xksuid";

import {
  ATTR_EXCEPTION_MESSAGE,
  ATTR_ERROR_TYPE,
  ATTR_GEN_AI_EVALUATION_EXPLANATION,
  ATTR_GEN_AI_EVALUATION_NAME,
  ATTR_GEN_AI_EVALUATION_SCORE_LABEL,
  ATTR_GEN_AI_EVALUATION_SCORE_VALUE,
  ATTR_EXCEPTION_STACKTRACE,
  ATTR_LANGWATCH_EVALUATION_ID,
  ATTR_LANGWATCH_EVALUATION_IS_GUARDRAIL,
  ATTR_LANGWATCH_EVALUATION_PASSED,
  ATTR_LANGWATCH_EVALUATION_STATUS,
  ATTR_LANGWATCH_EVALUATION_TYPE,
  EVENT_GEN_AI_EVALUATION_RESULT,
} from "../semconv/attributes";

/**
 * The status of a recorded evaluation, mirroring the Python
 * `Literal["processed", "skipped", "error"]` accepted by `add_evaluation`.
 */
export type EvaluationStatus = "processed" | "skipped" | "error";

/**
 * Explicit start/finish timestamps for an evaluation, in milliseconds since the
 * Unix epoch (matching how the LangWatch collector expects timestamps). `Date`
 * instances are also accepted and converted.
 */
export interface EvaluationTimestamps {
  /** When the evaluation started. */
  startedAt: Date | number;
  /** When the evaluation finished. */
  finishedAt: Date | number;
}

/**
 * Parameters for {@link LangWatchSpan.addEvaluation}. Only `name` is
 * required; every other field mirrors Python's `add_evaluation` signature
 * and is left off the event when omitted, as in the Python SDK.
 */
export interface AddEvaluationParams {
  /** Human-readable name of the evaluation (required). */
  name: string;
  /** Evaluation type/category (e.g. an evaluator slug). */
  type?: string;
  /**
   * Stable id for this evaluation. Auto-generated (`eval_<ksuid>`) when
   * omitted, mirroring Python's `PKSUID("eval")`.
   */
  evaluationId?: string;
  /** Whether this evaluation acted as a guardrail. */
  isGuardrail?: boolean;
  /** Processing status. Defaults to `"processed"`. */
  status?: EvaluationStatus;
  /** Whether the evaluation passed. */
  passed?: boolean;
  /** Numeric score for the evaluation. */
  score?: number;
  /** Categorical label for the evaluation. */
  label?: string;
  /** Free-form details/explanation. */
  details?: string;
  /** Optional error captured while evaluating. */
  error?: unknown;
  /** Optional explicit start/finish timestamps. */
  timestamps?: EvaluationTimestamps;
}

/** The convention's class for an error it has no class for. */
const UNCLASSIFIED_ERROR_TYPE = "_OTHER";

/** A Date, since OpenTelemetry reads a bare number as time since the process started. */
function toDate(value: Date | number): Date {
  return value instanceof Date ? value : new Date(value);
}

/** The error attributes: its class, its message and its stack trace. */
function errorAttributes(error: unknown): Attributes {
  if (error instanceof Error) {
    return {
      [ATTR_ERROR_TYPE]: error.name || UNCLASSIFIED_ERROR_TYPE,
      [ATTR_EXCEPTION_MESSAGE]: String(error),
      ...(error.stack ? { [ATTR_EXCEPTION_STACKTRACE]: error.stack } : {}),
    };
  }
  return { [ATTR_ERROR_TYPE]: UNCLASSIFIED_ERROR_TYPE, [ATTR_EXCEPTION_MESSAGE]: String(error) };
}

/** Every attribute whose value was given; OpenTelemetry drops null attribute values anyway. */
function definedAttributes(
  attributes: Record<string, string | number | boolean | undefined>,
): Attributes {
  return Object.fromEntries(
    Object.entries(attributes).filter(([, value]) => value !== undefined),
  ) as Attributes;
}

/**
 * Records a manual evaluation onto `span` as a `gen_ai.evaluation.result` span event. The event is
 * timed at `timestamps.finishedAt` when given.
 * @param span - The OpenTelemetry span the evaluation is about.
 * @param params - The evaluation parameters. See {@link AddEvaluationParams}.
 */
export function emitEvaluationEvent(span: Span, params: AddEvaluationParams): void {
  const attributes = {
    ...definedAttributes({
      [ATTR_GEN_AI_EVALUATION_NAME]: params.name,
      [ATTR_GEN_AI_EVALUATION_SCORE_VALUE]: params.score,
      [ATTR_GEN_AI_EVALUATION_SCORE_LABEL]: params.label,
      [ATTR_GEN_AI_EVALUATION_EXPLANATION]: params.details,
      [ATTR_LANGWATCH_EVALUATION_ID]: params.evaluationId ?? `eval_${generateKsuid()}`,
      [ATTR_LANGWATCH_EVALUATION_TYPE]: params.type,
      [ATTR_LANGWATCH_EVALUATION_STATUS]: params.status ?? "processed",
      [ATTR_LANGWATCH_EVALUATION_PASSED]: params.passed,
      [ATTR_LANGWATCH_EVALUATION_IS_GUARDRAIL]: params.isGuardrail,
    }),
    ...(params.error != null ? errorAttributes(params.error) : {}),
  };

  span.addEvent(
    EVENT_GEN_AI_EVALUATION_RESULT,
    attributes,
    params.timestamps ? toDate(params.timestamps.finishedAt) : undefined,
  );
}
