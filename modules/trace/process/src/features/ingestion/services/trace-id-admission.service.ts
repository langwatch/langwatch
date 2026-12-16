/**
 * Refuses a single write or span whose trace id names no trace, logged once (ADR-251).
 * Spec: specs/traces/trace-id-must-address-a-trace.feature
 */
import { ValidationError } from "@langwatch/handled-error";
import { createLogger } from "@langwatch/observability";

import {
  TRACE_ID_REFUSED,
  type TraceIdEntry,
  traceIdRefusalMessage,
  traceIdVerdictOf,
} from "../rules/trace-id-admission.rules.ts";

export class TraceIdAdmissionService {
  static create(): TraceIdAdmissionService {
    return new TraceIdAdmissionService();
  }

  private readonly logger = createLogger("langwatch:trace:app");

  private constructor() {}

  /** Returns when the id names a trace; otherwise logs the refusal and throws `refuse`'s error. */
  assertNamesATrace({
    traceId,
    entry,
    projectId,
    subject = "Trace ID",
    refuse = (message) => new ValidationError(message, { meta: { field: "traceId" } }),
  }: {
    traceId: string;
    entry: TraceIdEntry;
    projectId: string;
    subject?: string;
    refuse?: (message: string) => Error;
  }): void {
    const verdict = traceIdVerdictOf({ traceId, format: "free_form" });
    if (verdict === "names_a_trace") return;
    this.logger.warn({ entry, projectId, refused: { [verdict]: 1 } }, TRACE_ID_REFUSED);
    throw refuse(traceIdRefusalMessage({ refusal: verdict, subject }));
  }
}
