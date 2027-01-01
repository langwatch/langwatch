/**
 * Evaluation results recorded as span events, gated like the evaluation reads: their details,
 * inputs, explanation and error text can quote a tool call or the conversation.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import { canReadEvaluationContent, type Protections } from "@langwatch/trace-contract";

/** Our older SDKs' evaluation event: one attribute holding the result as JSON. */
const LANGWATCH_EVALUATION_CUSTOM_EVENT_NAME = "langwatch.evaluation.custom";
const LANGWATCH_EVALUATION_CUSTOM_PAYLOAD_KEY = "json_encoded_event";
/** OpenTelemetry's GenAI evaluation event, its result in flat attributes. */
const OTEL_EVALUATION_RESULT_EVENT_NAME = "gen_ai.evaluation.result";

const EVALUATION_EVENT_NAMES: ReadonlySet<string> = new Set([
  LANGWATCH_EVALUATION_CUSTOM_EVENT_NAME,
  OTEL_EVALUATION_RESULT_EVENT_NAME,
]);

/** Whether an event of this name records an evaluation result. */
export const isEvaluationEvent = (name: string): boolean => EVALUATION_EVENT_NAMES.has(name);

const REDACTED = "[REDACTED]";

/** Payload fields stating a fact about the result; any other field can quote content. */
const PAYLOAD_FACT_KEYS: ReadonlySet<string> = new Set([
  "evaluation_id",
  "evaluator_id",
  "span_id",
  "name",
  "type",
  "is_guardrail",
  "status",
  "passed",
  "score",
  "label",
  "cost_id",
  "timestamps",
]);

/** The standard event's attributes stating a fact; any other attribute can quote content. */
const RESULT_FACT_KEYS: ReadonlySet<string> = new Set([
  "gen_ai.evaluation.name",
  "gen_ai.evaluation.score.value",
  "gen_ai.evaluation.score.label",
  "gen_ai.response.id",
  "error.type",
  "langwatch.evaluation.id",
  "langwatch.evaluation.evaluator_id",
  "langwatch.evaluation.type",
  "langwatch.evaluation.status",
  "langwatch.evaluation.passed",
  "langwatch.evaluation.is_guardrail",
  "langwatch.evaluation.cost.amount",
  "langwatch.evaluation.cost.currency",
  "langwatch.evaluation.cost_id",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A payload field as `gateLegacyEvaluationContent` leaves it: an error keeps only its failure. */
function gatedPayloadField({ key, value }: { key: string; value: unknown }): unknown {
  if (PAYLOAD_FACT_KEYS.has(key)) return value;
  if (key === "error" && value != null) return { message: "", stacktrace: [] };

  return null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The older event's payload, JSON text or parsed, content withheld; unreadable goes whole. */
function gateCustomPayload(payload: unknown): unknown {
  const parsed = typeof payload === "string" ? parseJson(payload) : payload;
  if (!isRecord(parsed)) return REDACTED;
  const gated = Object.fromEntries(
    Object.entries(parsed).map(([key, value]) => [key, gatedPayloadField({ key, value })]),
  );

  return typeof payload === "string" ? JSON.stringify(gated) : gated;
}

function gatedAttribute({
  eventName,
  key,
  value,
}: {
  eventName: string;
  key: string;
  value: unknown;
}): unknown {
  if (eventName === LANGWATCH_EVALUATION_CUSTOM_EVENT_NAME) {
    return key === LANGWATCH_EVALUATION_CUSTOM_PAYLOAD_KEY ? gateCustomPayload(value) : REDACTED;
  }

  return RESULT_FACT_KEYS.has(key) ? value : REDACTED;
}

/** A span event as any read carries it: the trace timeline's rows and the span detail's events. */
type SpanEventLike = { name?: string; attributes?: Record<string, unknown> };

/** Withholds one evaluation event's content; every other event passes through unchanged. */
export type EvaluationEventGate = <E extends SpanEventLike>(event: E) => E;

function gateEvaluationEvent<E extends SpanEventLike>(event: E): E {
  const name: string | undefined = event.name;
  const attributes: Record<string, unknown> | undefined = event.attributes;
  if (!attributes || name === undefined || !EVALUATION_EVENT_NAMES.has(name)) return event;
  const gated = Object.fromEntries(
    Object.entries(attributes).map(([key, value]) => [
      key,
      gatedAttribute({ eventName: name, key, value }),
    ]),
  );

  // Each value keeps its own type (text stays text), so the event keeps its shape.
  return { ...event, attributes: gated } as E;
}

/**
 * Withholds an evaluation event's content from a viewer who may not read evaluation content,
 * keeping its name, score, verdict and label, as the evaluation reads do.
 */
export function evaluationEventContentGate({
  protections,
}: {
  protections: Protections;
}): EvaluationEventGate {
  return canReadEvaluationContent(protections) ? (event) => event : gateEvaluationEvent;
}
