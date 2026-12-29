import {
  type RecordedEvaluationRef,
  recordedEvaluationKey,
  type RecordedSpanRef,
  recordedSpanKey,
  TraceRecordedSpanRepository,
} from "../../features/ingestion/repositories/trace-recorded-span.repository.ts";

/** Holds the spans and evaluations a test says are recorded. */
export class MemoryTraceRecordedSpanRepository extends TraceRecordedSpanRepository {
  readonly #recorded = new Map<string, number[]>();
  readonly #evaluations = new Set<string>();

  static create(): MemoryTraceRecordedSpanRepository {
    return new MemoryTraceRecordedSpanRepository();
  }

  seed({ recordedAt, ...span }: RecordedSpanRef & { tenantId: string; recordedAt: number }): void {
    const key = recordedSpanKey(span);
    this.#recorded.set(key, [...(this.#recorded.get(key) ?? []), recordedAt]);
  }

  seedEvaluation({ tenantId, ...evaluation }: RecordedEvaluationRef & { tenantId: string }): void {
    this.#evaluations.add(`${tenantId}:${recordedEvaluationKey(evaluation)}`);
  }

  async findRecordedEvaluations({
    tenantId,
    evaluations,
  }: {
    tenantId: string;
    evaluations: readonly RecordedEvaluationRef[];
  }): Promise<ReadonlySet<string>> {
    return new Set(
      evaluations
        .map(recordedEvaluationKey)
        .filter((key) => this.#evaluations.has(`${tenantId}:${key}`)),
    );
  }

  async findRecordedAts({
    tenantId,
    spans,
  }: {
    tenantId: string;
    spans: readonly RecordedSpanRef[];
  }): Promise<ReadonlyMap<string, readonly number[]>> {
    const found = new Map<string, readonly number[]>();
    for (const span of spans) {
      const key = recordedSpanKey({ tenantId, ...span });
      const recordedAts = this.#recorded.get(key);
      if (recordedAts) found.set(key, recordedAts);
    }
    return found;
  }
}
