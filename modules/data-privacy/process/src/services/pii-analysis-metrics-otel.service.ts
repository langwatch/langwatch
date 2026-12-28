import {
  PII_LEVELS,
  type PiiEvaluationFailure,
  type PiiRedactionUse,
} from "@langwatch/data-privacy-contract";
import {
  counter,
  histogram,
  type CounterHandle,
  type HistogramHandle,
} from "@langwatch/observability/metrics";

import {
  batchSizeOf,
  type ModelErrorDetail,
  type PieceCallContext,
} from "../rules/pii-redaction-model.rules.ts";
import type { UnplaceableDetail } from "../rules/pii-redaction-split.rules.ts";
import type {
  PiiRedactionOutcomeTallyService,
  PiiRedactionTallySizes,
} from "./pii-redaction-outcome-tally.service.ts";

/** How a Presidio batch ended, as the counter labels it. */
export type PiiAnalysisOutcome = "processed" | "skipped" | "error";

/**
 * Series names and evaluator labels are pinned and read externally; renamed
 * series produce empty panels without error.
 */
export const PII_CHECKS_METRIC_NAME = "pii_checks";
export const PII_ANALYSIS_DURATION_METRIC_NAME = "evaluation_duration_milliseconds";
export const PII_ANALYSIS_STATUS_METRIC_NAME = "evaluation_status_counter";
export const PII_ANALYSIS_EVALUATOR_TYPE = "presidio/pii_detection";
/** The PII redaction model's own label on the duration and status series. */
export const PII_REDACTION_MODEL_EVALUATOR_TYPE = "pii_redaction_model";
export const PII_REDACTION_MODEL_FALLBACKS_METRIC_NAME = "pii_redaction_model_fallbacks";
export const PII_REDACTION_MODEL_REPEATS_HELD_METRIC_NAME = "pii_redaction_model_repeats_held";
/** Evaluator and guardrail checks the model did not answer, by reason (ADR-213). */
export const PII_EVALUATION_MODEL_FAILURES_METRIC_NAME = "pii_evaluation_model_failures";
/** Model calls that waited for a split slot or were retried once, by kind (ADR-207 v6). */
export const PII_REDACTION_MODEL_PRESSURE_METRIC_NAME = "pii_redaction_model_pressure";
/** How long each model call waited for a slot, by context and how the wait ended. */
export const PII_REDACTION_MODEL_SLOT_WAIT_METRIC_NAME =
  "pii_redaction_model_slot_wait_milliseconds";
/** Pieces answered from an earlier answer, sent to the model, kept or not (ADR-213 v3). */
export const PII_MODEL_PIECE_ANSWERS_METRIC_NAME = "pii_model_piece_answers";
/** Redaction batches Presidio analysed, by the level in force: alerted on (ADR-213). */
export const PII_PRESIDIO_CALLS_METRIC_NAME = "pii_presidio_calls";
/** The levels a batch can carry; each starts at 0, so no calls reads apart from not measured. */
const PRESIDIO_CALL_LEVELS = [...PII_LEVELS.filter((level) => level !== "disabled"), "unresolved"];

/** Which analysis service answered a batch; each keeps its own label on the shared series. */
export type PiiAnalysisMethod = "presidio" | "pii_redaction_model";

const EVALUATOR_TYPE_BY_METHOD: Readonly<Record<PiiAnalysisMethod, string>> = {
  presidio: PII_ANALYSIS_EVALUATOR_TYPE,
  pii_redaction_model: PII_REDACTION_MODEL_EVALUATOR_TYPE,
};

/** A batch the model cleared, answered now ("ok") or wholly from earlier answers ("held"). */
type ClearedBatch = Readonly<{
  organizationId: string;
  outcome: "ok" | "held";
  sizes?: PiiRedactionTallySizes;
}>;

/** One evaluator check the model answered or did not, for the per-day usage tally. */
type EvaluationTallied = Readonly<{
  organizationId: string;
  use: Extract<PiiRedactionUse, "evaluator" | "guardrail">;
  outcome: string;
  sizes: PiiRedactionTallySizes;
}>;

/**
 * Pressure on the model: a span that queued for split slots, a retry, a retry the model answered.
 */
export type PiiRedactionModelPressure = "slot_wait" | "retry" | "retry_succeeded";

/**
 * How a slot wait ended: the call got a slot, the run's deadline passed first, or the wait was
 * left as the breaker opened or another piece ended the run.
 */
export type PiiSlotWaitOutcome = "granted" | "timeout" | "abandoned";

/** One call's wait for a slot. No project, organization or text is recorded with it. */
export type PiiSlotWait = Readonly<{
  context: PieceCallContext;
  outcome: PiiSlotWaitOutcome;
  waitedMs: number;
}>;

/**
 * A piece's earlier answer: found ("hit"), not found ("miss"), kept after a call ("kept"), not
 * kept as it does not rebuild ("unkept"), or Redis was not read or written ("unavailable").
 */
export type PiiPieceAnswerOutcome = "hit" | "miss" | "kept" | "unkept" | "unavailable";

/** Why a batch routed to the model went to Presidio, or around patterns to the local masks. */
export type PiiRedactionModelFallbackReason =
  | "too_long"
  | "timeout"
  | "throttled"
  | "error"
  | "breaker_open"
  | "routing_error"
  | "not_licensed"
  | "busy"
  | "unplaceable"
  /** Cloud, priced, and no organization admin accepted the model's price yet. */
  | "not_accepted"
  /** Cloud, priced, credits released, and neither credits nor the monthly bill pays (ADR-250). */
  | "no_credits"
  /** Cloud, paid by LangWatch, and this month's cost passed the cap (pii-model-financing). */
  | "financing_capped"
  /** Around patterns: the organization's 0.90 USD of the day is used, or could not be read. */
  | "daily_limit"
  | "daily_spend_unread"
  /** A routed project whose policy could not be resolved, so its level was not known. */
  | "level_unresolved";

/**
 * Which `error` or `unplaceable` it was, beside the reason; `backlog` is a `busy` span shed before
 * any call, as the spans before it left it no time to finish (ADR-207 v14).
 */
export type PiiRedactionModelFallbackDetail = ModelErrorDetail | UnplaceableDetail | "backlog";

/** What a fallback is counted with besides its reason; the organization also tallies it. */
type FallbackScope = Readonly<{
  organizationId?: string | undefined;
  detail?: PiiRedactionModelFallbackDetail | undefined;
  /** The batch's characters, counted as one of four sizes. */
  characters?: number | undefined;
  /** The batch's sizes for the per-day usage tally. */
  sizes?: PiiRedactionTallySizes | undefined;
}>;

/** External PII analysis counts and durations, pushed over OTLP. */
export class PiiAnalysisMetricsOtelService {
  /** `outcomes`: where routed batches are tallied per organization, when the process keeps it. */
  static create(
    input: { outcomes?: Pick<PiiRedactionOutcomeTallyService, "record"> } = {},
  ): PiiAnalysisMetricsOtelService {
    const series = {
      checks: counter({
        name: PII_CHECKS_METRIC_NAME,
        description: "Number of PII checks for the given method",
      }),
      duration: histogram({
        name: PII_ANALYSIS_DURATION_METRIC_NAME,
        description: "Duration of evaluations in milliseconds",
      }),
      status: counter({
        name: PII_ANALYSIS_STATUS_METRIC_NAME,
        description: "Count of evaluations status results",
      }),
      modelFallbacks: counter({
        name: PII_REDACTION_MODEL_FALLBACKS_METRIC_NAME,
        description: "Batches routed to the PII redaction model that it did not answer, by reason",
      }),
      modelRepeatsHeld: counter({
        name: PII_REDACTION_MODEL_REPEATS_HELD_METRIC_NAME,
        description:
          "Texts the PII redaction model cleared from an earlier answer, in a cleared span",
      }),
      evaluationFailures: counter({
        name: PII_EVALUATION_MODEL_FAILURES_METRIC_NAME,
        description: "PII evaluator and guardrail checks the PII model did not answer, by reason",
      }),
      presidioCalls: counter({
        name: PII_PRESIDIO_CALLS_METRIC_NAME,
        description: "PII redaction batches analysed by Presidio, by the PII level in force",
        zeroSeries: PRESIDIO_CALL_LEVELS.map((level) => ({ level })),
      }),
      modelPressure: counter({
        name: PII_REDACTION_MODEL_PRESSURE_METRIC_NAME,
        description:
          "PII model slot waits, calls sent again and calls answered after that, by kind",
      }),
      slotWait: histogram({
        name: PII_REDACTION_MODEL_SLOT_WAIT_METRIC_NAME,
        description: "How long PII model calls waited for a slot, by context and outcome",
      }),
      pieceAnswers: counter({
        name: PII_MODEL_PIECE_ANSWERS_METRIC_NAME,
        description: "PII model pieces answered from an earlier answer or not, by outcome",
      }),
    };
    return new PiiAnalysisMetricsOtelService(series, input.outcomes);
  }

  private constructor(
    private readonly series: {
      checks: CounterHandle;
      duration: HistogramHandle;
      status: CounterHandle;
      modelFallbacks: CounterHandle;
      modelRepeatsHeld: CounterHandle;
      evaluationFailures: CounterHandle;
      presidioCalls: CounterHandle;
      modelPressure: CounterHandle;
      slotWait: HistogramHandle;
      pieceAnswers: CounterHandle;
    },
    private readonly outcomes: Pick<PiiRedactionOutcomeTallyService, "record"> | undefined,
  ) {}

  analysisCalled(method: string): void {
    this.series.checks.inc({ method });
  }

  analysisObserved(durationMs: number, method: PiiAnalysisMethod): void {
    this.series.duration.observe(durationMs, { evaluator_type: EVALUATOR_TYPE_BY_METHOD[method] });
  }

  analysisFinished(outcome: PiiAnalysisOutcome, method: PiiAnalysisMethod): void {
    this.series.status.inc({ evaluator_type: EVALUATOR_TYPE_BY_METHOD[method], status: outcome });
  }

  /**
   * With its organization, a fallback is also tallied for staff to read per day, its detail
   * joined to the reason (`unplaceable-rebuild`) so the staff function reads it as one word.
   */
  modelFellBack(reason: PiiRedactionModelFallbackReason, scope: FallbackScope = {}): void {
    const { organizationId, detail, characters, sizes } = scope;
    this.series.modelFallbacks.inc({
      reason,
      ...(detail ? { detail } : {}),
      ...(characters === undefined ? {} : { size: batchSizeOf(characters) }),
    });
    if (organizationId) {
      const outcome = detail ? `${reason}-${detail}` : reason;
      this.outcomes?.record({ organizationId, outcome, ...(sizes ? { sizes } : {}) });
    }
  }

  /** A slot wait or a retry, for redaction spans and evaluator checks alike. */
  modelPressure(kind: PiiRedactionModelPressure): void {
    this.series.modelPressure.inc({ kind });
  }

  /**
   * A slot granted at once records 0 ms, so the count is every call that queued for a slot. A call
   * refused before it queued (open breaker, full queue) records nothing.
   */
  slotWaited({ context, outcome, waitedMs }: PiiSlotWait): void {
    this.series.slotWait.observe(Math.max(0, waitedMs), { context, outcome });
  }

  /** Starts timing one call's wait for a slot; the returned function records how it ended. */
  slotWaitStarted(context: PieceCallContext): (outcome: PiiSlotWaitOutcome) => void {
    // Monotonic, as the call's own duration.
    const askedAt = performance.now();
    return (outcome) =>
      this.slotWaited({ context, outcome, waitedMs: performance.now() - askedAt });
  }

  pieceAnswers(outcome: PiiPieceAnswerOutcome, pieces: number): void {
    if (pieces > 0) this.series.pieceAnswers.inc({ outcome }, pieces);
  }

  evaluationFailed(reason: PiiEvaluationFailure): void {
    this.series.evaluationFailures.inc({ reason });
  }

  /** `level`: the effective PII level, or `unresolved` when none was resolved. */
  presidioCalled(level: string): void {
    this.series.presidioCalls.inc({ level });
  }

  /** A span that held none adds nothing, so every cleared span may report its count. */
  modelRepeatsHeld(texts: number): void {
    if (texts > 0) this.series.modelRepeatsHeld.inc({}, texts);
  }

  /** A batch the model cleared, tallied for staff to read per day beside the fallbacks. */
  modelCleared(batch: ClearedBatch): void {
    this.outcomes?.record(batch);
  }

  /** An evaluator check's outcome and sizes, tallied apart from trace masking. */
  evaluationTallied({ organizationId, use, outcome, sizes }: EvaluationTallied): void {
    this.outcomes?.record({ organizationId, outcome, use, sizes });
  }
}

/** What the model service counts: its fallbacks, the batches it cleared and the texts it held. */
export type PiiModelMetrics = Pick<
  PiiAnalysisMetricsOtelService,
  | "modelFellBack"
  | "modelRepeatsHeld"
  | "modelCleared"
  | "evaluationTallied"
  | "evaluationFailed"
  | "modelPressure"
  | "slotWaitStarted"
>;
