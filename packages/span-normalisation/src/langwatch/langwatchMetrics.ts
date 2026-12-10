import { ATTR_KEYS } from "../attributeKeys.ts";
import { type ExtractorContext, takeAttribute } from "../canonicalAttributes.ts";
import { isRecord } from "../canonicalGuard.ts";
import { isLangWatchStructuredValue } from "./langwatchStructuredValue.ts";

const LANGWATCH_RULE_PREFIX = "langwatch";

export function canonicaliseLangWatchMetrics(ctx: ExtractorContext): void {
  canonicaliseMetrics(ctx);
  canonicaliseEvaluation(ctx);
}

/** The metrics record a span carries, whether wrapped in a structured value or sent bare. */
function parseMetricsValue(rawMetrics: unknown): Record<string, unknown> | null {
  const structured = isLangWatchStructuredValue(rawMetrics) ? rawMetrics : null;
  if (structured && isRecord(structured.value)) return structured.value;
  if (isRecord(rawMetrics)) return rawMetrics;

  return null;
}

/** The first key that carries a finite number, under either spelling. */
function findNumberField(metrics: Record<string, unknown>, ...keys: string[]): number | null {
  for (const key of keys) {
    const value = metrics[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
  }

  return null;
}

const isPositive = (value: number): boolean => value > 0;
const isNonNegative = (value: number): boolean => value >= 0;

/** One metric key, its canonical attribute, the spellings it arrives under, and what it accepts. */
const METRIC_FIELDS = [
  {
    attribute: ATTR_KEYS.GEN_AI_USAGE_INPUT_TOKENS,
    keys: ["promptTokens", "prompt_tokens"],
    rule: "metrics.promptTokens",
    accepts: isPositive,
  },
  {
    attribute: ATTR_KEYS.GEN_AI_USAGE_OUTPUT_TOKENS,
    keys: ["completionTokens", "completion_tokens"],
    rule: "metrics.completionTokens",
    accepts: isPositive,
  },
  {
    attribute: ATTR_KEYS.GEN_AI_USAGE_REASONING_TOKENS,
    keys: ["reasoningTokens", "reasoning_tokens"],
    rule: "metrics.reasoningTokens",
    accepts: isPositive,
  },
  {
    attribute: ATTR_KEYS.LANGWATCH_SPAN_COST,
    keys: ["cost"],
    rule: "metrics.cost",
    accepts: isPositive,
  },
  {
    attribute: ATTR_KEYS.GEN_AI_SERVER_TIME_TO_FIRST_TOKEN,
    keys: ["firstTokenMs", "first_token_ms"],
    rule: "metrics.firstTokenMs",
    accepts: isNonNegative,
  },
] as const;

function canonicaliseMetrics(ctx: ExtractorContext): void {
  const rawMetrics = takeAttribute(ctx.bag.attrs, ATTR_KEYS.LANGWATCH_METRICS);
  if (rawMetrics === void 0) return;

  const metricsValue = parseMetricsValue(rawMetrics);
  if (!metricsValue) return;

  for (const field of METRIC_FIELDS) {
    const value = findNumberField(metricsValue, ...field.keys);
    if (value === null || !field.accepts(value)) continue;

    ctx.setAttrIfAbsent(field.attribute, value);
    ctx.recordRule(`${LANGWATCH_RULE_PREFIX}:${field.rule}`);
  }

  const tokensEstimated = metricsValue.tokensEstimated ?? metricsValue.tokens_estimated;
  if (tokensEstimated === true) {
    ctx.setAttr(ATTR_KEYS.LANGWATCH_TOKENS_ESTIMATED, true);
    ctx.recordRule(`${LANGWATCH_RULE_PREFIX}:metrics.tokensEstimated`);
  }
}

interface EvaluationFields {
  name: unknown;
  label: unknown;
  score: unknown;
  rule: string;
}

/** The three semconv evaluation attributes one evaluation event carries. */
function applyEvaluationPayload(ctx: ExtractorContext, evaluation: EvaluationFields): void {
  if (typeof evaluation.name === "string") {
    ctx.setAttrIfAbsent(ATTR_KEYS.GEN_AI_EVALUATION_NAME, evaluation.name);
  }
  if (typeof evaluation.label === "string") {
    ctx.setAttrIfAbsent(ATTR_KEYS.GEN_AI_EVALUATION_SCORE_LABEL, evaluation.label);
  }
  if (typeof evaluation.score === "number") {
    ctx.setAttrIfAbsent(ATTR_KEYS.GEN_AI_EVALUATION_SCORE_VALUE, evaluation.score);
  }
  ctx.recordRule(`${LANGWATCH_RULE_PREFIX}:${evaluation.rule}`);
}

/** A score value as a finite number, or null for anything else (a blank text included). */
function scoreOf(raw: unknown): number | null {
  const blank = typeof raw !== "number" && (typeof raw !== "string" || raw.trim() === "");
  const score = blank ? Number.NaN : Number(raw);
  return Number.isFinite(score) ? score : null;
}

/** The standard event's fields: one set, or none when it names no evaluation. */
function standardEvaluationFields(attributes: Record<string, unknown>): EvaluationFields[] {
  const name = attributes["gen_ai.evaluation.name"];
  if (typeof name !== "string" || name.trim() === "") return [];
  return [
    {
      name,
      label: attributes["gen_ai.evaluation.score.label"],
      score: scoreOf(attributes["gen_ai.evaluation.score.value"]),
      rule: "evaluation.result",
    },
  ];
}

/** The older SDK event's fields: one set, or none when its payload does not parse. */
function customEvaluationFields(jsonPayload: unknown): EvaluationFields[] {
  if (jsonPayload === void 0 || jsonPayload === null) return [];
  try {
    const parsed: unknown = typeof jsonPayload === "string" ? JSON.parse(jsonPayload) : jsonPayload;
    if (!isRecord(parsed)) return [];
    return [
      { name: parsed.name, label: parsed.label, score: parsed.score, rule: "evaluation.custom" },
    ];
  } catch {
    return [];
  }
}

function evaluationFieldsOf(event: {
  name: string;
  attributes: Record<string, unknown>;
}): EvaluationFields[] {
  if (event.name === "gen_ai.evaluation.result") return standardEvaluationFields(event.attributes);
  if (event.name === "langwatch.evaluation.custom") {
    return customEvaluationFields(event.attributes.json_encoded_event);
  }
  return [];
}

/** The first evaluation event on the span, the standard one or our older SDKs', maps to semconv. */
function canonicaliseEvaluation(ctx: ExtractorContext): void {
  const [first] = ctx.bag.events.events.flatMap(evaluationFieldsOf);
  if (first) applyEvaluationPayload(ctx, first);
}
