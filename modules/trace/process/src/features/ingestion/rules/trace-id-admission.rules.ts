/** Why a trace id cannot name a trace (ADR-251). */
export type TraceIdRefusal = "blank" | "nul_byte" | "zero";

/** The rule's answer: the id names a trace, or the reason it cannot. */
export type TraceIdVerdict = "names_a_trace" | TraceIdRefusal;

/** OTLP's 16-byte ids, as hex, or the free-form ids the REST doors and other modules send. */
export type TraceIdFormat = "otlp" | "free_form";

/** Each entry that hands a span on with a trace id it did not mint. */
export type TraceIdEntry = "otlp" | "collector" | "tracked_event" | "metadata" | "module_api";

/** The sixteen zero bytes OpenTelemetry defines as the invalid trace id, as hex. */
const OTLP_INVALID_TRACE_ID = "0".repeat(32);

const REFUSAL_PHRASES: Readonly<Record<TraceIdRefusal, string>> = {
  blank: "is empty or only whitespace",
  nul_byte: "holds a NUL byte",
  zero: "is all zeros, which OpenTelemetry defines as invalid",
};

/** The one warning every entry logs, once per refused request, with counts by reason. */
export const TRACE_ID_REFUSED = "Refused spans whose trace id cannot name a trace";

/**
 * Whether `traceId` names a trace. Any id but a blank one, one holding a NUL byte or, over
 * OTLP, the all-zero one does, hex or not, of any length. See ADR-251.
 */
export function traceIdVerdictOf({
  traceId,
  format,
}: {
  traceId: string;
  format: TraceIdFormat;
}): TraceIdVerdict {
  if (traceId.includes("\u0000")) return "nul_byte";
  if (traceId.trim().length === 0) return "blank";
  if (format === "otlp" && traceId === OTLP_INVALID_TRACE_ID) return "zero";
  return "names_a_trace";
}

/** What the sender is told: `<subject> holds a NUL byte`. */
export function traceIdRefusalMessage({
  refusal,
  subject,
}: {
  refusal: TraceIdRefusal;
  subject: string;
}): string {
  return `${subject} ${REFUSAL_PHRASES[refusal]}`;
}

/** How many spans each reason refused, for the warning line. */
export function traceIdRefusalCounts(
  refusals: readonly TraceIdRefusal[],
): Partial<Record<TraceIdRefusal, number>> {
  const counts: Partial<Record<TraceIdRefusal, number>> = {};
  for (const refusal of refusals) counts[refusal] = (counts[refusal] ?? 0) + 1;
  return counts;
}
