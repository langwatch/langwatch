/**
 * The PII evaluator's text, settings and result on the PII model (ADR-213), shaped as langevals'
 * Presidio evaluator shaped them.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import {
  PII_CHECK_REFUSAL_TEXTS,
  PII_PRICE_SETTINGS_PATH,
  piiCheckDatingOf,
  type PiiCheckRefusal,
  type PiiEvaluationAccess,
  type PiiEvaluationFailure,
  type PiiEvaluationOnModel,
  type PiiLocalEvaluation,
  type PiiModelPlanRequiredError,
} from "@langwatch/data-privacy-contract";
import { convertTo } from "@langwatch/dataset-contract";
import {
  EVALUATION_PII_MONTHLY_MAXIMUM_SKIP_REASON,
  type EvaluatorUnavailability,
  PII_CHECKS_MAXIMUM_MAIL,
  PII_SIMPLE_CHECK_CANNOT_LOOK,
} from "@langwatch/evaluation-contract";
import {
  AVAILABLE_EVALUATORS,
  type Evaluator,
  PII_DETECTION_EVALUATOR,
  piiEntitySwitchesOf,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { PII_ENTITY_CHOICES } from "@langwatch/monitor-contract/draft";
import { fromDate } from "@langwatch/time";

import { NOT_RUN_SKIP_REASONS } from "./evaluation-backfill.rules.ts";
import type { CausedEvaluationResult } from "./evaluation-failure-cause.rules.ts";

/** The threshold langevals' Presidio evaluator defaults to. */
const DEFAULT_MIN_THRESHOLD = 0.5;

const PII_SETTINGS = AVAILABLE_EVALUATORS[PII_DETECTION_EVALUATOR]?.settings;
const thresholdDefault: unknown = PII_SETTINGS?.min_threshold?.default;
const DEFAULT_THRESHOLD =
  typeof thresholdDefault === "number" ? thresholdDefault : DEFAULT_MIN_THRESHOLD;

/** What a PII check of an online evaluation is dated by; empty where its evaluator dates it. */
export function piiDateFieldsOf({
  createdAt,
  evaluatorSince,
  keepsPiiAge,
  evaluator,
}: Pick<MonitorWithEvaluator, "createdAt" | "evaluatorSince" | "keepsPiiAge"> & {
  evaluator?: Pick<Evaluator, "createdAt"> | null | undefined;
}): Readonly<{ piiDatedAt?: number }> {
  const dating = piiCheckDatingOf({
    madeAt: fromDate(createdAt),
    movedAt: evaluatorSince ? fromDate(evaluatorSince) : null,
    evaluatorMadeAt: evaluator ? fromDate(evaluator.createdAt) : null,
    keepsAge: keepsPiiAge,
  });
  return dating.kind === "own_date" ? { piiDatedAt: dating.at.epochMilliseconds } : {};
}

/** The input and output joined as langevals joins them; empty when both are. */
export function piiEvaluationTextOf(data: Record<string, unknown>): string {
  const input = convertTo(data.input, "string") ?? "";
  const output = convertTo(data.output, "string") ?? "";
  return `${input}\n\n${output}`.trim();
}

/** The entities switched on, read by {@link piiEntitySwitchesOf}, and a finding's threshold. */
export function piiEvaluationSettingsOf(settings: Record<string, unknown> | undefined): {
  entities: string[];
  minThreshold: number;
} {
  const entities = piiEntitySwitchesOf(settings?.entities);
  const threshold = settings?.min_threshold;
  return {
    entities: Object.keys(entities).filter((name) => entities[name]),
    minThreshold: typeof threshold === "number" ? threshold : DEFAULT_THRESHOLD,
  };
}

/** The model's answer as the PII evaluator's result, each finding named by its typed marker. */
export function piiEvaluationResultOf({
  answer,
  minThreshold,
}: {
  answer: Extract<PiiEvaluationOnModel, { kind: "answered" }>;
  minThreshold: number;
}): SingleEvaluationResult {
  const findings = answer.findings.filter((finding) => finding.score >= minThreshold);
  const named = findings.map(
    (finding) => `[${finding.entity_type}] (likelihood: ${finding.score})`,
  );
  return {
    status: "processed",
    score: findings.length,
    passed: findings.length === 0,
    details: findings.length === 0 ? null : `PII detected: ${named.join(", ")}`,
    raw_response: { results: findings, anonymized: answer.anonymized },
    ...(answer.priceUsd !== undefined && {
      cost: { currency: "USD", amount: answer.priceUsd },
    }),
  };
}

/** How to get the PII model, by why it did not answer: the end of a sentence. */
const WAY_TO_MODEL = {
  plan: "upgrade to a paid plan for the PII model",
  price: "have an admin accept the PII model's price",
  contact: "contact support@langwatch.ai for the PII model",
  selfHosted: "set up the PII model on this server (Enterprise licence)",
} as const;
export type WayToPiiModel = keyof typeof WAY_TO_MODEL;

/** The way to the PII model for a check the simple one answers in its place. */
export function wayToPiiModelOf(
  asked: PiiEvaluationOnModel | PiiModelPlanRequiredError,
): WayToPiiModel {
  if (!("kind" in asked)) return "plan";
  if (asked.kind !== "not_paid") return "selfHosted";
  if (asked.reason === "price_not_accepted") return "price";
  return asked.reason === "plan_required" ? "plan" : "contact";
}

const LABELS = new Map(PII_ENTITY_CHOICES.map(({ key, label }) => [key.toUpperCase(), label]));

/** What was not looked for, by the editor's own labels; a type it has none for stays as asked. */
function labelsOf(entities: readonly string[]): string {
  const inSentence = (label: string) =>
    label.replace(/^[A-Z](?=[a-z])/, (first) => first.toLowerCase());
  return entities
    .map((entity) => {
      const label = LABELS.get(entity);
      return label ? inSentence(label) : entity;
    })
    .join(", ");
}

/** The most the labels may take, so the sentence fits a stored error's 200 characters. */
const LABELS_MAX_LENGTH = 36;

/** Says that not one of the asked types was looked for, and what to change. */
function lookedForNoneTextOf({
  notLookedFor,
  way,
}: {
  notLookedFor: readonly string[];
  way: WayToPiiModel;
}): string {
  const labels = labelsOf(notLookedFor);
  const types =
    labels.length <= LABELS_MAX_LENGTH ? labels : `the ${notLookedFor.length} types asked`;
  return `PII not checked: the simple check cannot look for ${types} in this text. Add a type such as email addresses, or ${WAY_TO_MODEL[way]}.`;
}

/**
 * The simple check's answer: its cost is zero, and what it did not look for is named. One that
 * could look for nothing is skipped; as a guardrail it is an error, so it never reads as a pass.
 */
export function piiEvaluationResultOfLocalAnswer({
  answer,
  entities,
  guardrail,
  way,
}: {
  answer: PiiLocalEvaluation;
  entities: readonly string[];
  guardrail: boolean;
  way: WayToPiiModel;
}): SingleEvaluationResult {
  const lookedForNothing =
    answer.notLookedFor.length > 0 && answer.notLookedFor.length >= entities.length;
  if (lookedForNothing && answer.findings.length === 0) {
    const details = lookedForNoneTextOf({ notLookedFor: answer.notLookedFor, way });
    if (!guardrail) return { status: "skipped", details };
    return { status: "error", error_type: PII_SIMPLE_CHECK_CANNOT_LOOK, details, traceback: [] };
  }
  const named = answer.findings.map((finding) => `[${finding.entity_type}]`);
  const details = [
    ...(named.length > 0 ? [`PII detected: ${named.join(", ")}`] : []),
    ...(answer.notLookedFor.length > 0 ? [`Not checked: ${labelsOf(answer.notLookedFor)}.`] : []),
  ];
  return {
    status: "processed",
    score: answer.findings.length,
    passed: answer.findings.length === 0,
    details: details.length === 0 ? null : details.join(". "),
    raw_response: { results: answer.findings, anonymized: answer.anonymized },
    cost: { currency: "USD", amount: 0 },
  };
}

/**
 * Who the simple check stands in for the model for: `any_check` where the server has no model,
 * `existing_check` where the organization has no payer, `no_check` otherwise.
 */
export function piiSimpleCheckScopeOf(
  asked: PiiEvaluationOnModel | PiiModelPlanRequiredError,
): "any_check" | "existing_check" | "no_check" {
  if (!("kind" in asked)) return asked.meta.selfHosted === false ? "existing_check" : "no_check";
  if (asked.kind === "answered") return "no_check";
  if (asked.kind === "failed") return asked.reason === "not_configured" ? "any_check" : "no_check";
  return asked.reason === "monthly_maximum_reached" ? "no_check" : "existing_check";
}

/** What each failure tells the reader of the evaluation. */
const FAILURE_DETAILS: Readonly<Record<PiiEvaluationFailure, string>> = {
  not_configured: "the PII model is not set up on this server",
  busy: "the PII model has too many long texts waiting, try again shortly",
  breaker_open: "the PII model is unavailable, try again shortly",
  timeout: "the PII model did not answer before the evaluation deadline",
  throttled: "the PII model is throttled, try again shortly",
  error: "the PII model call failed",
  routing_error: "the organization's plan could not be read",
};

/** A check the model did not answer, as an error result: never a Presidio one (ADR-213). */
export function piiEvaluationErrorOf(reason: PiiEvaluationFailure): SingleEvaluationResult {
  return {
    status: "error",
    error_type: `pii_model_${reason}`,
    details: `PII detection could not run: ${FAILURE_DETAILS[reason]}.`,
    traceback: [],
  };
}

/** A guardrail that is not paid for: skipped with the reason, its text goes through unchecked. */
export function piiNotPaidResultOf({ message }: { message: string }): CausedEvaluationResult {
  return { status: "skipped", details: message, reason: NOT_RUN_SKIP_REASONS.piiPlanRequired };
}

/** The reason a check with no payer is stored with: none of them was judged. */
const REFUSAL_SKIP_REASONS: Readonly<Record<PiiCheckRefusal, string>> = {
  price_not_accepted: NOT_RUN_SKIP_REASONS.piiPriceNotAccepted,
  not_chargeable: NOT_RUN_SKIP_REASONS.piiNotChargeable,
  plan_required: NOT_RUN_SKIP_REASONS.piiPlanRequired,
  monthly_maximum_reached: EVALUATION_PII_MONTHLY_MAXIMUM_SKIP_REASON,
};

/** A check with no payer: skipped with why. */
function piiRefusedResultOf(reason: PiiCheckRefusal): CausedEvaluationResult {
  return {
    status: "skipped",
    details: PII_CHECK_REFUSAL_TEXTS[reason],
    reason: REFUSAL_SKIP_REASONS[reason],
  };
}

/** The evaluation result of any answer, or of why there is none. */
export function piiEvaluationResultOfAnswer({
  answer,
  minThreshold,
}: {
  answer: PiiEvaluationOnModel;
  minThreshold: number;
}): SingleEvaluationResult {
  if (answer.kind === "answered") return piiEvaluationResultOf({ answer, minThreshold });
  if (answer.kind === "not_paid") return piiRefusedResultOf(answer.reason);
  return piiEvaluationErrorOf(answer.reason);
}

const PII_CHECKS_MAIL = "mailto:support@langwatch.ai?subject=Turn%20on%20PII%20checks";

const CLOUD_PLAN_REQUIRED: EvaluatorUnavailability = {
  reason: "PII detection needs a paid plan.",
  howToEnable: "Upgrade your plan to use it.",
  upgrade: true,
};

/** What the picker says about each reason a check has no payer. */
const NOT_PAID_AVAILABILITY: Readonly<Record<PiiCheckRefusal, EvaluatorUnavailability>> = {
  price_not_accepted: {
    reason: "PII checks are a paid feature on this plan.",
    howToEnable: "An organization admin can accept the price in Settings, Data privacy.",
    link: { label: "Open Data privacy", href: PII_PRICE_SETTINGS_PATH },
  },
  not_chargeable: {
    reason: "PII checks are a paid feature, and we cannot charge for them on this plan yet.",
    howToEnable: "Contact us to turn them on.",
    link: { label: "Contact us", href: PII_CHECKS_MAIL },
  },
  plan_required: CLOUD_PLAN_REQUIRED,
  monthly_maximum_reached: {
    reason: "This month's maximum for PII checks is reached.",
    howToEnable: "Checks run again next month (UTC). Contact us to raise the maximum.",
    link: { label: "Contact us", href: PII_CHECKS_MAXIMUM_MAIL },
  },
};

/** An empty input and output: nothing to look for, so a pass with no call. */
export const PII_EVALUATION_EMPTY_RESULT: SingleEvaluationResult = {
  status: "processed",
  score: 0,
  passed: true,
  details: null,
  raw_response: { results: [], anonymized: "" },
  cost: { currency: "USD", amount: 0 },
};

/** Whether the picker can offer the PII evaluator, why not when not, and if no model runs here. */
export function piiEvaluatorAvailabilityOf(
  access: PiiEvaluationAccess,
): Readonly<{ unavailable?: EvaluatorUnavailability; runsSimpleCheck?: true }> {
  if (access.kind === "not_configured") return { runsSimpleCheck: true };
  if (access.kind === "plan_required") {
    const unavailable = access.selfHosted
      ? {
          reason: "PII detection needs an Enterprise licence.",
          howToEnable: "Add an Enterprise licence to this server to use it.",
          upgrade: true,
        }
      : CLOUD_PLAN_REQUIRED;
    return { unavailable };
  }
  if (access.kind === "not_paid") return { unavailable: NOT_PAID_AVAILABILITY[access.reason] };
  return {};
}
