/**
 * Automation's erasure facts (ADR-217): it erases its sent-alert records of traces deleted
 * forever and records this fact on its own pipeline; trace folds it as the owner's progress.
 */
export const AUTOMATION_TRACE_ERASURE_PIPELINE_NAME = "automation_trace_erasure" as const;
export const AUTOMATION_TRACE_ERASURE_AGGREGATE_TYPE = "automation_trace_erasure" as const;
export const AUTOMATION_TRACE_ROWS_ERASED_EVENT_TYPE = "lw.automation.trace_rows_erased" as const;
export const AUTOMATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE =
  "lw.automation.trace_rows_erase_failed" as const;
export const AUTOMATION_TRACE_ERASURE_EVENT_VERSION = "2026-12-02" as const;
