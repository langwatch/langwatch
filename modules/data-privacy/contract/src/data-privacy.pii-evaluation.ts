/**
 * One evaluator or guardrail text checked on the PII redaction model (ADR-213).
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */

import type { PiiCheckRefusal } from "./data-privacy.pii-financing.ts";

/**
 * The longest text the PII model takes, in UTF-16 code units (`text.length`), as it is cut and
 * billed: most emoji count as two. A longer evaluator, guardrail or API text is refused with
 * `PiiTextTooLongError`; trace processing redacts this much and truncates the rest.
 */
export const PII_MODEL_MAX_TEXT_CHARACTERS = 1_000_000;

/** The text an evaluator checks, with the entities and threshold its settings name. */
export type PiiEvaluationOnModelInput = Readonly<{
  projectId: string;
  text: string;
  /** Analyzer entity names, any case: only these are looked for. */
  entities: readonly string[];
  /** The confidence a finding needs to count. */
  minThreshold: number;
  /**
   * The evaluation this check belongs to, when it has one: a retry of it is billed once. A check
   * without one is billed as its own call, so two checks of the same text are two calls.
   */
  requestKey?: string | undefined;
  /** The caller's own deadline or cancel: the call stops with it, and the model is not blamed. */
  signal?: AbortSignal | undefined;
  /** The check runs as a guardrail: counted apart from evaluators in the staff usage counts. */
  guardrail?: boolean | undefined;
  /** The online evaluation the check is for, whose day its spend row is charged to (ADR-275). */
  onlineEvaluation?:
    | Readonly<{ id: string; name: string; backfillId?: string | undefined }>
    | undefined;
}>;

/**
 * One finding the model reported, as Presidio's analyzer reports it, in code points of the text.
 * Where its position cannot be trusted it covers the whole piece of the text it was found in.
 */
export type PiiModelFinding = Readonly<{
  entity_type: string;
  score: number;
  start: number;
  end: number;
}>;

/**
 * Why the model gave no answer: no model on this deployment, a full split queue, the breaker open,
 * a timeout (the model's or the caller's deadline), a throttle, a failed call, or an organization
 * that could not be read. Nothing is billed.
 */
export type PiiEvaluationFailure =
  | "not_configured"
  | "busy"
  | "breaker_open"
  | "timeout"
  | "throttled"
  | "error"
  | "routing_error";

/**
 * Whether a project's organization can run the PII evaluator, for the evaluator picker: on the
 * model, refused for its plan or for want of a payer, on a deployment with no model, or `unknown`
 * when unreadable.
 */
export type PiiEvaluationAccess =
  | Readonly<{ kind: "available" }>
  | Readonly<{ kind: "plan_required"; selfHosted: boolean }>
  | Readonly<{ kind: "not_paid"; reason: PiiCheckRefusal }>
  | Readonly<{ kind: "not_configured" }>
  | Readonly<{ kind: "unknown" }>;

/**
 * The model's answer, or why there is none. An organization without a paid plan (self-hosted,
 * without the Enterprise licence) is refused with `PiiModelPlanRequiredError` instead.
 */
export type PiiEvaluationOnModel =
  | Readonly<{
      kind: "answered";
      findings: readonly PiiModelFinding[];
      /** The text with each finding masked, when the model sent one. */
      anonymized: string | undefined;
      /**
       * What the PII model meter billed for this check: 0 on the free list and self-hosted,
       * absent when its priced fact could not be recorded.
       */
      priceUsd?: number | undefined;
    }>
  /** The check has no payer, so it did not run: the evaluation is skipped, never an error. */
  | Readonly<{ kind: "not_paid"; reason: PiiCheckRefusal }>
  | Readonly<{ kind: "failed"; reason: PiiEvaluationFailure }>;

/** The text an evaluator checks inside this process, with the entities its settings name. */
export type PiiLocalEvaluationInput = Readonly<{
  projectId: string;
  text: string;
  /** Analyzer entity names, any case: only these are looked for. */
  entities: readonly string[];
  /** The check runs as a guardrail: counted apart from evaluators in the staff usage counts. */
  guardrail?: boolean | undefined;
}>;

/** The outcome a check answered in this process is tallied under, apart from the model's. */
export const PII_SIMPLE_CHECK_OUTCOME = "simple_check";

/**
 * What the check in this process found, shaped as the model's answer. Its findings have no
 * confidence, so every score is 1.
 */
export type PiiLocalEvaluation = Readonly<{
  kind: "answered";
  findings: readonly PiiModelFinding[];
  /** The text with each finding masked as the model masks it, `<PERSON>`. */
  anonymized: string;
  /** Asked entities it cannot find, in any text or in this one: never read them as absent. */
  notLookedFor: readonly string[];
}>;
