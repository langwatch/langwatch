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
 * The model's answer, or `not_routed`: the organization is not on the model, the model failed or
 * the text is over its cap. Nothing is billed then, and the caller runs Presidio as before.
 */
export type PiiEvaluationOnModel =
  | Readonly<{
      kind: "answered";
      findings: readonly PiiModelFinding[];
      /** The text with each finding masked, when the model sent one. */
      anonymized: string | undefined;
    }>
  | Readonly<{ kind: "not_routed" }>;
