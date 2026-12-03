/**
 * The PII evaluator's text, settings and result on the PII model (ADR-211), in the shape stored
 * evaluator configs and results already use.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import type {
  PiiEvaluationAccess,
  PiiEvaluationFailure,
  PiiEvaluationOnModel,
} from "@langwatch/data-privacy-contract";
import { convertTo } from "@langwatch/dataset-contract";
import type { EvaluatorUnavailability } from "@langwatch/evaluation-contract";
import { AVAILABLE_EVALUATORS, type SingleEvaluationResult } from "@langwatch/evaluator-contract";

/** The wire id stored evaluator configs and API callers use. */
export const PII_DETECTION_EVALUATOR = "presidio/pii_detection";

/** The threshold when the catalogue names none. */
const DEFAULT_MIN_THRESHOLD = 0.5;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const PII_SETTINGS = AVAILABLE_EVALUATORS[PII_DETECTION_EVALUATOR]?.settings;
const entitiesDefault: unknown = PII_SETTINGS?.entities?.default;
const thresholdDefault: unknown = PII_SETTINGS?.min_threshold?.default;
const DEFAULT_ENTITIES: Record<string, unknown> = isRecord(entitiesDefault) ? entitiesDefault : {};
const DEFAULT_THRESHOLD =
  typeof thresholdDefault === "number" ? thresholdDefault : DEFAULT_MIN_THRESHOLD;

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
    ...DEFAULT_ENTITIES,
    ...(isRecord(given) ? given : {}),
  };
  const threshold = settings?.min_threshold;
  return {
    entities: Object.keys(entities).filter((name) => entities[name] === true),
    minThreshold: typeof threshold === "number" ? threshold : DEFAULT_THRESHOLD,
  };
}

/** The model's answer as the evaluator's result: one point of score per finding. */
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

/** What each failure tells the reader of the evaluation. */
const FAILURE_DETAILS: Readonly<Record<PiiEvaluationFailure, string>> = {
  not_configured: "this deployment has no PII model configured",
  busy: "the PII model has too many long texts waiting, try again shortly",
  breaker_open: "the PII model is unavailable, try again shortly",
  timeout: "the PII model did not answer before the evaluation deadline",
  throttled: "the PII model is throttled, try again shortly",
  error: "the PII model call failed",
  routing_error: "the organization's plan could not be read",
};

/** A check the model did not answer, as an error result (ADR-211). */
export function piiEvaluationErrorOf(reason: PiiEvaluationFailure): SingleEvaluationResult {
  return {
    status: "error",
    error_type: `pii_model_${reason}`,
    details: `PII detection could not run: ${FAILURE_DETAILS[reason]}.`,
    traceback: [],
  };
}

/** An empty input and output: nothing to look for, so a pass with no call. */
export const PII_EVALUATION_EMPTY_RESULT: SingleEvaluationResult = {
  status: "processed",
  score: 0,
  passed: true,
  details: null,
  raw_response: { results: [], anonymized: "" },
};

/** Whether the picker can offer the PII evaluator to this organization, and why not when not. */
export function piiEvaluatorAvailabilityOf(
  access: PiiEvaluationAccess,
): Readonly<{ unavailable?: EvaluatorUnavailability }> {
  if (access.kind === "plan_required") {
    const unavailable = access.selfHosted
      ? {
          reason:
            "PII detection runs on the LangWatch PII model, which needs an Enterprise licence.",
          howToEnable: "Add an Enterprise licence to this server to use it.",
          upgrade: true,
        }
      : {
          reason: "PII detection runs on the LangWatch PII model, which needs a paid plan.",
          howToEnable: "Upgrade your plan to use it.",
          upgrade: true,
        };
    return { unavailable };
  }
  if (access.kind === "not_configured") {
    return {
      unavailable: {
        reason:
          "PII detection runs on the LangWatch PII model, which is not set up on this server.",
        howToEnable:
          "Set PII_REDACTION_MODEL_ENDPOINT to the model's address and restart LangWatch.",
      },
    };
  }
  return {};
}
