/**
 * OpenTelemetry's GenAI evaluation event, `gen_ai.evaluation.result`, read as an evaluation: the
 * one shape every evaluation sent on a trace is read in. The attributes are semantic conventions
 * v1.38.0's event plus the `langwatch.evaluation.*` extension (ADR-231).
 * @see modules/evaluation/specs/otel-evaluation-result.feature
 */
import { createHash } from "node:crypto";

import type { ReportEvaluationCommandData } from "@langwatch/evaluation-contract";
import { z } from "zod";

export const OTEL_EVALUATION_RESULT_EVENT_NAME = "gen_ai.evaluation.result";

/** The attribute keys of the canonical shape: the convention's, then LangWatch's extension. */
export const EVALUATION_RESULT_ATTRIBUTES = {
  name: "gen_ai.evaluation.name",
  scoreValue: "gen_ai.evaluation.score.value",
  scoreLabel: "gen_ai.evaluation.score.label",
  explanation: "gen_ai.evaluation.explanation",
  responseId: "gen_ai.response.id",
  errorType: "error.type",
  errorMessage: "exception.message",
  /** Semantic conventions v1.39 and earlier also define `error.message`. */
  olderErrorMessage: "error.message",
  errorStacktrace: "exception.stacktrace",
  evaluationId: "langwatch.evaluation.id",
  evaluatorId: "langwatch.evaluation.evaluator_id",
  type: "langwatch.evaluation.type",
  status: "langwatch.evaluation.status",
  passed: "langwatch.evaluation.passed",
  isGuardrail: "langwatch.evaluation.is_guardrail",
  costAmount: "langwatch.evaluation.cost.amount",
  costCurrency: "langwatch.evaluation.cost.currency",
  costId: "langwatch.evaluation.cost_id",
} as const;

const A = EVALUATION_RESULT_ATTRIBUTES;

/** An absent attribute is null; a sent one is kept as sent. */
const textSchema = z
  .string()
  .optional()
  .transform((value) => value ?? null);

/** A name that is absent or blank names nothing. */
const nameSchema = textSchema.transform((value) =>
  value === null || value.trim() === "" ? null : value,
);

/** A number that is not finite is null. */
const numberSchema = textSchema.transform((text) => {
  if (text === null || text.trim() === "") return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
});

/** Only `true` and `false` are a boolean; anything else is null. */
const BOOLEANS: Readonly<Record<string, boolean>> = { true: true, false: false };
const booleanSchema = textSchema.transform((text) =>
  text === null ? null : (BOOLEANS[text] ?? null),
);

const statusSchema = textSchema.transform((text) =>
  text === "processed" || text === "skipped" || text === "error" ? text : null,
);

/** Every attribute of the canonical shape, from the flat map `normalizeOtlpAttributeMap` gives. */
const resultAttributesSchema = z
  .object({
    [A.name]: nameSchema,
    [A.scoreValue]: numberSchema,
    [A.scoreLabel]: textSchema,
    [A.explanation]: textSchema,
    [A.responseId]: textSchema,
    [A.errorType]: textSchema,
    [A.errorMessage]: textSchema,
    [A.olderErrorMessage]: textSchema,
    [A.evaluationId]: nameSchema,
    [A.evaluatorId]: nameSchema,
    [A.status]: statusSchema,
    [A.passed]: booleanSchema,
    [A.isGuardrail]: booleanSchema,
    [A.costAmount]: numberSchema,
    [A.costCurrency]: textSchema,
    [A.costId]: textSchema,
    [A.errorStacktrace]: textSchema,
  })
  .transform((attributes) => ({
    name: attributes[A.name],
    score: attributes[A.scoreValue],
    label: attributes[A.scoreLabel],
    explanation: attributes[A.explanation],
    responseId: attributes[A.responseId],
    errorType: attributes[A.errorType],
    errorMessage: attributes[A.errorMessage] ?? attributes[A.olderErrorMessage],
    evaluationId: attributes[A.evaluationId],
    evaluatorId: attributes[A.evaluatorId],
    status: attributes[A.status],
    passed: attributes[A.passed],
    isGuardrail: attributes[A.isGuardrail],
    costAmount: attributes[A.costAmount],
    costCurrency: attributes[A.costCurrency],
    costId: attributes[A.costId],
    errorStacktrace: attributes[A.errorStacktrace],
  }));

type ResultAttributes = z.output<typeof resultAttributesSchema>;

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
 * A status the sender named wins. Without one, an `error.type` is an errored run and anything
 * else a processed one.
 */
function statusOf(attributes: ResultAttributes): "processed" | "skipped" | "error" {
  return attributes.status ?? (attributes.errorType === null ? "processed" : "error");
}

/** A cost in US dollars is the run's cost; any other currency records none. */
function costUsdColumn({ costAmount, costCurrency }: ResultAttributes): { costUsd?: number } {
  if (costAmount === null || costAmount < 0) return {};
  return (costCurrency ?? "USD").toUpperCase() === "USD" ? { costUsd: costAmount } : {};
}

/**
 * The report for one result, or none without the required name. A label's meaning is the
 * evaluator's own, so it never becomes a pass or a fail: only `langwatch.evaluation.passed` does.
 * Only a processed run has a verdict; an errored or skipped run's stray score is none.
 */
export function otelEvaluationReports(result: OtelEvaluationResult): ReportEvaluationCommandData[] {
  const { tenantId, traceId, spanId, identity, occurredAt } = result;
  const attributes = resultAttributesSchema.parse(result.attributes);
  const { name } = attributes;
  if (name === null) return [];

  const status = statusOf(attributes);
  const hasVerdict = status === "processed";
  return [
    {
      tenantId,
      evaluationId: attributes.evaluationId ?? evaluationIdOf({ traceId, spanId, name, identity }),
      evaluatorId: attributes.evaluatorId ?? result.deriveEvaluatorId(name),
      evaluatorType: "custom",
      evaluatorName: name,
      traceId,
      ...(attributes.isGuardrail === null ? {} : { isGuardrail: attributes.isGuardrail }),
      status,
      score: hasVerdict ? attributes.score : null,
      passed: hasVerdict ? attributes.passed : null,
      label: hasVerdict ? attributes.label : null,
      details: attributes.explanation,
      ...(attributes.responseId === null
        ? {}
        : { inputs: { [A.responseId]: attributes.responseId } }),
      error: attributes.errorMessage ?? attributes.errorType,
      errorDetails: attributes.errorStacktrace,
      costId: attributes.costId,
      ...costUsdColumn(attributes),
      occurredAt,
    },
  ];
}
