import type { Event } from "@langwatch/eventing";
import { toEpochMs } from "@langwatch/time";
import { SPAN_RECEIVED_EVENT_TYPE } from "@langwatch/trace-contract";
import {
  importedSpanDataSchema,
  isUncountedImportedSpan,
} from "@langwatch/trace-contract/trace-import";

/** An imported span that started before the month it arrived in (ADR-289). */
export function isUncountedImport(event: Event): boolean {
  if (event.type !== SPAN_RECEIVED_EVENT_TYPE) return false;
  const parsed = importedSpanDataSchema.safeParse(event.data);
  return (
    parsed.success &&
    isUncountedImportedSpan({ data: parsed.data, receivedAtMs: toEpochMs(event.createdAt) })
  );
}
