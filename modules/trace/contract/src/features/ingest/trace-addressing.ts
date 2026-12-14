/**
 * Whether an id can name a trace: something is left once NUL bytes and whitespace are removed.
 * Ingest still stores blank ids, so each trace-event consumer checks this before it reads the
 * trace or names it in a command. Spec: specs/trace-processing/blank-trace-id-consumers.feature
 */
export function addressesATrace(traceId: string): boolean {
  return traceId.replaceAll("\u0000", "").trim().length > 0;
}

/** The warning a consumer logs, with `traceAddressingOf`'s skip fields, for a blank-id event. */
export const BLANK_TRACE_ID_SKIPPED = "Skipping a trace event whose trace id addresses no trace";

type TraceAddressing =
  | { addresses: true }
  | { addresses: false; skip: { consumer: string; tenantId: string; traceIdLength: number } };

/** Whether a consumer's trace id addresses a trace; `skip` carries the fields to log it under. */
export function traceAddressingOf({
  traceId,
  tenantId,
  consumer,
}: {
  traceId: string;
  tenantId: string;
  consumer: string;
}): TraceAddressing {
  if (addressesATrace(traceId)) return { addresses: true };
  return { addresses: false, skip: { consumer, tenantId, traceIdLength: traceId.length } };
}
