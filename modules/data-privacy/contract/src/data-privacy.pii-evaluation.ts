/**
 * One evaluator or guardrail text checked on the PII redaction model (ADR-211).
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */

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
}>;

/** One finding the model reported, as Presidio's analyzer reports it. */
export type PiiModelFinding = Readonly<{
  entity_type: string;
  score: number;
  start: number;
  end: number;
}>;

/**
 * Why the model gave no answer: no model on this deployment, a text over the split cap, split
 * slots all taken, the breaker open, a timeout, a throttle, a failed call, or an organization that
 * could not be read. The check ends in error and nothing is billed.
 */
export type PiiEvaluationFailure =
  | "not_configured"
  | "too_long"
  | "busy"
  | "breaker_open"
  | "timeout"
  | "throttled"
  | "error"
  | "routing_error";

/**
 * Whether a project's organization can run the PII evaluator, for the evaluator picker: on the
 * model, refused for its plan, on a deployment with no model, or `unknown` when it could not be read.
 */
export type PiiEvaluationAccess =
  | Readonly<{ kind: "available" }>
  | Readonly<{ kind: "plan_required"; selfHosted: boolean }>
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
    }>
  | Readonly<{ kind: "failed"; reason: PiiEvaluationFailure }>;
