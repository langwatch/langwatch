import {
  type RecordedSpanRef,
  recordedSpanKey,
  TraceRecordedSpanRepository,
} from "../../features/ingestion/repositories/trace-recorded-span.repository.ts";

/** Holds the spans a test says are recorded. */
export class MemoryTraceRecordedSpanRepository extends TraceRecordedSpanRepository {
  readonly #recorded = new Map<string, number[]>();

  static create(): MemoryTraceRecordedSpanRepository {
    return new MemoryTraceRecordedSpanRepository();
  }

  seed({ recordedAt, ...span }: RecordedSpanRef & { tenantId: string; recordedAt: number }): void {
    const key = recordedSpanKey(span);
    this.#recorded.set(key, [...(this.#recorded.get(key) ?? []), recordedAt]);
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
