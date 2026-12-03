// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * Governance's erasure facts (ADR-217): it erases its OCSF events and KPI rows of traces deleted forever and records
 * these facts on its own pipeline; trace folds them as the owner's progress or failure.
 */
export const GOVERNANCE_TRACE_ERASURE_PIPELINE_NAME = "governance_trace_erasure" as const;
export const GOVERNANCE_TRACE_ERASURE_AGGREGATE_TYPE = "governance_trace_erasure" as const;
export const GOVERNANCE_TRACE_ROWS_ERASED_EVENT_TYPE = "lw.governance.trace_rows_erased" as const;
/** Its retries for a marked chunk ran out; trace folds it as the owner's failure. */
export const GOVERNANCE_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE =
  "lw.governance.trace_rows_erase_failed" as const;
export const GOVERNANCE_TRACE_ERASURE_EVENT_VERSION = "2026-12-02" as const;
