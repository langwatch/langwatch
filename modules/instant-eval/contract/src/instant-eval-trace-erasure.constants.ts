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
