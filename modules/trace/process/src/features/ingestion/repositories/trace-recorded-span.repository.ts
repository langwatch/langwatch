export type RecordedSpanRef = Readonly<{ traceId: string; spanId: string }>;

/** The one name of a span in the event log: it is stored once under this key. */
export function recordedSpanKey({
  tenantId,
  traceId,
  spanId,
}: RecordedSpanRef & { tenantId: string }): string {
  return `${tenantId}:${traceId}:${spanId}`;
}

export type RecordedEvaluationRef = Readonly<{
  traceId: string;
  evaluationId: string;
  occurredAt: number;
}>;

/** The one name of a collector's evaluation in the event log: one per report. */
export function recordedEvaluationKey({
  traceId,
  evaluationId,
  occurredAt,
}: RecordedEvaluationRef): string {
  return `${traceId}:${evaluationId}:collector_evaluation:${occurredAt}`;
}

/** What a project has recorded already: the live projections add up whatever they are given. */
export abstract class TraceRecordedSpanRepository {
  /** When each span that is there was recorded, in milliseconds, by `recordedSpanKey`. */
  abstract findRecordedAts(input: {
    tenantId: string;
    spans: readonly RecordedSpanRef[];
  }): Promise<ReadonlyMap<string, readonly number[]>>;

  /** The `recordedEvaluationKey` of each evaluation that is there. */
  abstract findRecordedEvaluations(input: {
    tenantId: string;
    evaluations: readonly RecordedEvaluationRef[];
  }): Promise<ReadonlySet<string>>;
}
