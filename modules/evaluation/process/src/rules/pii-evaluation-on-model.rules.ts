/**
 * The PII evaluator's text, settings and result when the PII redaction model answers it
 * (ADR-211), shaped as langevals' Presidio evaluator shapes them.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import type { PiiEvaluationOnModel } from "@langwatch/data-privacy-contract";
import { convertTo } from "@langwatch/dataset-contract";
import { AVAILABLE_EVALUATORS, type SingleEvaluationResult } from "@langwatch/evaluator-contract";

export const PII_DETECTION_EVALUATOR = "presidio/pii_detection";

const PII_DEFAULTS = AVAILABLE_EVALUATORS[PII_DETECTION_EVALUATOR].settings;

/** The input and output joined as langevals joins them; empty when both are. */
export function piiEvaluationTextOf(data: Record<string, unknown>): string {
  const input = convertTo(data.input, "string") ?? "";
  const output = convertTo(data.output, "string") ?? "";
  return `${input}\n\n${output}`.trim();
}

/** The entities switched on, over the evaluator's defaults, and the threshold a finding needs. */
export function piiEvaluationSettingsOf(settings: Record<string, unknown> | undefined): {
  entities: string[];
  minThreshold: number;
} {
  const given = settings?.entities;
  const entities: Record<string, unknown> = {
    ...PII_DEFAULTS.entities.default,
    ...(given && typeof given === "object" ? given : {}),
  };
  const threshold = settings?.min_threshold;
  return {
    entities: Object.keys(entities).filter((name) => entities[name] === true),
    minThreshold: typeof threshold === "number" ? threshold : PII_DEFAULTS.min_threshold.default,
  };
}

/** The model's answer as the Presidio evaluator's result: one point of score per finding. */
export function piiEvaluationResultOf({
  answer,
  minThreshold,
}: {
  answer: Extract<PiiEvaluationOnModel, { kind: "answered" }>;
  minThreshold: number;
}): SingleEvaluationResult {
  const findings = answer.findings.filter((finding) => finding.score >= minThreshold);
  const named = findings.map((finding) => `${finding.entity_type} (likelihood: ${finding.score})`);
  return {
    status: "processed",
    score: findings.length,
    passed: findings.length === 0,
    details: findings.length === 0 ? null : `PII detected: ${named.join(", ")}`,
    raw_response: { results: findings, anonymized: answer.anonymized },
  };
}
