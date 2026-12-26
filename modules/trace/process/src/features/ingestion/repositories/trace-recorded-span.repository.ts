export type RecordedSpanRef = Readonly<{ traceId: string; spanId: string }>;

/** The one name of a span in the event log: it is stored once under this key. */
export function recordedSpanKey({
  tenantId,
  traceId,
  spanId,
}: RecordedSpanRef & { tenantId: string }): string {
  return `${tenantId}:${traceId}:${spanId}`;
}

/** Which spans a project has recorded: the live projections add up whatever they are given. */
export abstract class TraceRecordedSpanRepository {
  /** When each span that is there was recorded, in milliseconds, by `recordedSpanKey`. */
  abstract findRecordedAts(input: {
    tenantId: string;
    spans: readonly RecordedSpanRef[];
  }): Promise<ReadonlyMap<string, readonly number[]>>;
}
