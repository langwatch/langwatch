/**
 * Webhook's erasure facts (ADR-217): it clears the caller's data from the deliveries of traces
 * deleted forever and records these facts on its own pipeline; trace folds them as the owner's
 * progress or failure.
 */
export const WEBHOOK_TRACE_ERASURE_PIPELINE_NAME = "webhook_trace_erasure" as const;
export const WEBHOOK_TRACE_ERASURE_AGGREGATE_TYPE = "webhook_trace_erasure" as const;
export const WEBHOOK_TRACE_ROWS_ERASED_EVENT_TYPE = "lw.webhook.trace_rows_erased" as const;
/** Its retries for a marked chunk ran out; trace folds it as the owner's failure. */
export const WEBHOOK_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE =
  "lw.webhook.trace_rows_erase_failed" as const;
export const WEBHOOK_TRACE_ERASURE_EVENT_VERSION = "2026-12-02" as const;
