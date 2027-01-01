/**
 * What the public evaluation doors reach the Evaluation capability with. The
 * wire schemas those doors publish stay beside their declaration; these are the
 * shapes the operations themselves take.
 */
import type { EvaluatorEngine, SingleEvaluationResult } from "@langwatch/evaluator-contract";

/**
 * What the evaluator runtime is handed. Two arms: a built-in evaluator takes
 * the six canonical fields, a custom or code evaluator whatever it declares.
 */
export type EvaluationDispatchData =
  | Readonly<{
      type: "default";
      data: Record<string, unknown>;
      /** Other fields the caller sent, which an LLM judge's prompt may name. */
      placeholders?: Record<string, unknown>;
      /** The placeholders are content too: a judge is asked though input and output are empty. */
      judgesPlaceholders?: true;
    }>
  | Readonly<{ type: "custom"; data: Record<string, unknown> }>;

/** One saved or configured monitor, as the evaluate doors read it. */
export type EvaluationMonitorSummary = Readonly<{
  id: string;
  name: string;
  checkType: string;
  parameters: unknown;
  enabled: boolean;
  /** What one run judges: `trace`, `thread` or `batch`, a whole window of traces. */
  level?: string | undefined;
  /** The saved evaluator the monitor runs; absent when it runs a bare check type. */
  evaluatorId?: string | null | undefined;
  /** What its PII check is dated by, epoch ms; absent where its evaluator's versions date it. */
  piiDatedAt?: number | undefined;
  /** The evaluator version the monitor resolves; null when it has no evaluator or no versions. */
  evaluatorVersion: number | null;
  /** The judge engine whose failing answers decide `passed`; null when it marks none. */
  verdictEngine?: EvaluatorEngine | null | undefined;
}>;

/** One saved evaluator, resolved for a run of it. */
export type SavedEvaluatorResolution = Readonly<{
  checkType: string;
  settings: Record<string, unknown>;
  name: string;
  evaluatorId: string;
  requiredFields?: string[] | undefined;
  /** The version that runs: the pinned one, else the latest; null when it has none. */
  evaluatorVersion: number | null;
  /** The judge engine whose failing answers decide `passed`; null when it marks none. */
  verdictEngine?: EvaluatorEngine | null | undefined;
}>;

/** One row addressed by the slug it carries inside a project. */
export type EvaluationSlugLookup = Readonly<{ projectId: string; slug: string }>;

/** The guardrails that run one saved evaluator. */
export type EvaluationGuardrailsLookup = Readonly<{ projectId: string; evaluatorId: string }>;

/** A row a slug resolved to, where only its identity is read. */
export type EvaluationSlugMatch = Readonly<{ id: string }>;

/** Running one evaluator over one input. */
export type RunEvaluatorInput = Readonly<{
  projectId: string;
  /** A built-in evaluator type, `custom/<workflowId>` or `code/<evaluatorId>`. */
  evaluatorType: string;
  data: EvaluationDispatchData;
  settings: Record<string, unknown>;
  /** The settings' model is a default filled in, not one the evaluator or the call names. */
  isDefaultModel?: boolean | undefined;
  workflowId?: string | null;
  /** The saved evaluator being run, so a workflow evaluator runs the version it pinned. */
  evaluatorId?: string | null;
  /** The version a code evaluator runs; absent, its latest. */
  evaluatorVersion?: number | null;
  /** What a PII check of an online evaluation is dated by, as the monitor resolved it. */
  piiDatedAt?: number | undefined;
  /** Aborts the downstream judge once the caller's deadline passes or its answer is moot. */
  signal?: AbortSignal | undefined;
  /** How long the caller waits for the answer; absent, as long as the engine call can take. */
  answerWithinMs?: number | undefined;
  /** Set only on a guardrail check: which part of the call it judges (ADR-174 decision 16). */
  guardrailDirection?: GuardrailCheckDirection | undefined;
  /** A guardrail run over REST or SDK: it blocks a request, so its judge has less time. */
  isGuardrail?: boolean | undefined;
  /** The guardrail's online evaluation, which its judge calls' spend rows name (ADR-275). */
  onlineEvaluation?: Readonly<{ id: string; name: string }> | undefined;
  /** The judge engine whose failing answers decide `passed` (ADR-238); absent, the result's own. */
  verdictEngine?: EvaluatorEngine | null | undefined;
}>;

/** The part of a gateway call a guardrail check judges, as the data plane names it. */
export type GuardrailCheckDirection = "request" | "response" | "stream_chunk";

/** One guardrail's evaluator run, bounded by the caller's signal and its own deadline. */
export type GuardrailCheckInput = Readonly<{
  projectId: string;
  evaluatorType: string;
  settings: Record<string, unknown>;
  /** The call's text, and by name each other variable a judge's prompt reads. */
  data: Readonly<Record<string, string>> & Readonly<{ input: string; output: string }>;
  /** The monitor's mappings; a code or workflow evaluator reads its variables through them. */
  mappings?: unknown;
  /** The saved workflow a `workflow` evaluator runs; other check types name their own. */
  workflowId?: string | null | undefined;
  /** The saved evaluator the guardrail runs, so a workflow evaluator runs its pinned version. */
  evaluatorId?: string | null | undefined;
  /** What a PII check is dated by, in epoch ms, when its evaluator does not date it (ADR-213). */
  piiDatedAt?: number | undefined;
  direction: GuardrailCheckDirection;
  /** The version a code evaluator runs, as the monitor resolved it; absent, the latest. */
  evaluatorVersion?: number | null;
  /** The guardrail, and the monitor its cost is recorded against. */
  guardrail: Readonly<{ id: string; name: string; monitorId: string }>;
  /** The judge engine whose failing answers decide `passed`, as the monitor resolved it. */
  verdictEngine?: EvaluatorEngine | null | undefined;
  signal?: AbortSignal | undefined;
  deadlineMs?: number | undefined;
}>;

/** The evaluator's result, or why the run stopped before it had one. */
export type GuardrailCheckOutcome =
  | Readonly<{ status: "evaluated"; result: SingleEvaluationResult }>
  | Readonly<{ status: "stopped"; by: "deadline" | "cancelled" }>;

/** Which model the project's cascade resolves for one feature key. */
export type EvaluationModelLookup = Readonly<{ projectId: string; featureKey: string }>;

/** One saved evaluator, addressed by either of the two names it answers to. */
export type SavedEvaluatorLookup = Readonly<{ projectId: string; idOrSlug: string }>;

/** What running an evaluator cost, as the ledger records it. */
export type EvaluationCostRecord = Readonly<{
  id: string;
  projectId: string;
  /** `EVALUATION_TEST`: a test of an unsaved online evaluation, never reported (ADR-244). */
  costType: "GUARDRAIL" | "TRACE_CHECK" | "BATCH_EVALUATION" | "EVALUATION_TEST";
  costName: string;
  referenceType: "CHECK" | "BATCH" | "PROJECT";
  referenceId: string;
  amount: number;
  currency: string;
  extraInfo?: Record<string, unknown> | undefined;
}>;

/** One row of a dataset evaluation, as `POST /api/dataset/evaluate` writes it. */
export type DatasetEvaluationRow = Readonly<{
  id: string;
  experimentId: string;
  projectId: string;
  data: Record<string, unknown>;
  status: string;
  score: number | null;
  passed: boolean | null;
  label: string | null;
  details: string;
  cost: number;
  evaluation: string;
  datasetSlug: string;
  datasetId: string;
}>;
