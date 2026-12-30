/**
 * Stable Instant Eval event and command identifiers. The aggregate is one RUN
 * and the queue lane is the tenant. @see dev/docs/adr/153-instant-eval-run-is-a-judgment-job.md
 */

export const INSTANT_EVAL_EVENT_TYPES = {
  REQUESTED: "lw.obs.instant_eval.requested",
  PLANNED: "lw.obs.instant_eval.planned",
  PAGE_JUDGED: "lw.obs.instant_eval.page_judged",
  CANCEL_REQUESTED: "lw.obs.instant_eval.cancel_requested",
  FINISHED: "lw.obs.instant_eval.finished",
  /** A routed page that reported after its run finished, billed on its own (ADR-190 d3). */
  LATE_PAGE_BILLED: "lw.obs.instant_eval.late_page_billed",
  /** A failed attempt or a late answer, billed on a row of its own (ADR-190 decision 20). */
  SPEND_BESIDE_BILLED: "lw.obs.instant_eval.spend_beside_billed",
  /** A page that failed for good; the run finishes as failed and bills its judged pages. */
  PAGE_FAILED: "lw.obs.instant_eval.page_failed",
} as const;

export const INSTANT_EVAL_PROCESSING_EVENT_TYPES = [
  INSTANT_EVAL_EVENT_TYPES.REQUESTED,
  INSTANT_EVAL_EVENT_TYPES.PLANNED,
  INSTANT_EVAL_EVENT_TYPES.PAGE_JUDGED,
  INSTANT_EVAL_EVENT_TYPES.CANCEL_REQUESTED,
  INSTANT_EVAL_EVENT_TYPES.FINISHED,
  INSTANT_EVAL_EVENT_TYPES.LATE_PAGE_BILLED,
  INSTANT_EVAL_EVENT_TYPES.SPEND_BESIDE_BILLED,
  INSTANT_EVAL_EVENT_TYPES.PAGE_FAILED,
] as const;

export const INSTANT_EVAL_COMMAND_TYPES = {
  REQUEST: "lw.obs.instant_eval.request",
  RECORD_PLANNED: "lw.obs.instant_eval.record_planned",
  RECORD_PAGE_JUDGED: "lw.obs.instant_eval.record_page_judged",
  REQUEST_CANCEL: "lw.obs.instant_eval.request_cancel",
  RECORD_FINISHED: "lw.obs.instant_eval.record_finished",
  RECORD_LATE_PAGE_BILLED: "lw.obs.instant_eval.record_late_page_billed",
  RECORD_SPEND_BESIDE_BILLED: "lw.obs.instant_eval.record_spend_beside_billed",
  RECORD_PAGE_FAILED: "lw.obs.instant_eval.record_page_failed",
} as const;

/** The aggregate one run's events belong to. */
export const INSTANT_EVAL_AGGREGATE_TYPE = "instant_eval_run";

/** The pipeline those events flow through. */
export const INSTANT_EVAL_PIPELINE_NAME = "instant_eval_processing";

/** Event schema versions, calendar versioned. */
export const INSTANT_EVAL_EVENT_VERSIONS = {
  REQUESTED: "2026-09-18",
  PLANNED: "2026-09-18",
  // The router's fields are additive and default, so a pod not yet rolled reads them.
  PAGE_JUDGED: "2026-09-18",
  CANCEL_REQUESTED: "2026-09-18",
  FINISHED: "2026-09-18",
  LATE_PAGE_BILLED: "2026-10-30",
  SPEND_BESIDE_BILLED: "2026-12-26",
  PAGE_FAILED: "2026-11-24",
} as const;

/** Projection schema versions, calendar versioned. */
export const INSTANT_EVAL_PROJECTION_VERSIONS = {
  RUN: "2026-09-18",
} as const;

/** How a run ended. */
export const INSTANT_EVAL_OUTCOMES = ["finished", "failed", "cancelled"] as const;

export type InstantEvalOutcome = (typeof INSTANT_EVAL_OUTCOMES)[number];

/**
 * Instant Eval's erasure facts (ADR-217): it erases its judgments of traces deleted forever and
 * records this fact on its own pipeline; trace folds it as the owner's progress.
 */
export const INSTANT_EVAL_TRACE_ERASURE_PIPELINE_NAME = "instant_eval_trace_erasure" as const;
export const INSTANT_EVAL_TRACE_ERASURE_AGGREGATE_TYPE = "instant_eval_trace_erasure" as const;
export const INSTANT_EVAL_TRACE_ROWS_ERASED_EVENT_TYPE =
  "lw.instant_eval.trace_rows_erased" as const;
/** Its retries for a marked chunk ran out; trace folds it as the owner's failure. */
export const INSTANT_EVAL_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE =
  "lw.instant_eval.trace_rows_erase_failed" as const;
export const INSTANT_EVAL_TRACE_ERASURE_EVENT_VERSION = "2026-12-02" as const;
