import type { CanonicalLogRecord } from "@langwatch/log-contract";

import { CanonicalLogRecordAppendRepository } from "../canonical-log-record-append.repository.ts";

/** Canonical logs held in memory: one row per tenant and record id, newest acceptance wins. */
export class MemoryCanonicalLogRecordAppendRepository extends CanonicalLogRecordAppendRepository {
  readonly #records = new Map<string, CanonicalLogRecord>();

  protected constructor() {
    super();
  }

  static create(): MemoryCanonicalLogRecordAppendRepository {
    return new MemoryCanonicalLogRecordAppendRepository();
  }

  /** Every record held, one per tenant and record id. */
  records(): readonly CanonicalLogRecord[] {
    return [...this.#records.values()];
  }

  async ensureLogRecord(record: CanonicalLogRecord): Promise<void> {
    const key = `${record.tenantId}:${record.recordId}`;
    const existing = this.#records.get(key);
    if (existing && existing.acceptedAt > record.acceptedAt) return;
    this.#records.set(key, record);
  }

  async ensureLogRecords(records: CanonicalLogRecord[]): Promise<void> {
    for (const record of records) await this.ensureLogRecord(record);
  }

  async findRecordIdsOfTraces(input: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<string[]> {
    return this.#ofTraces(input).map(([, record]) => record.recordId);
  }

  async eraseTraces(input: { tenantId: string; traceIds: readonly string[] }): Promise<void> {
    for (const [key] of this.#ofTraces(input)) this.#records.delete(key);
  }

  #ofTraces({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): [string, CanonicalLogRecord][] {
    return [...this.#records].filter(
      ([, record]) =>
        record.tenantId === tenantId &&
        (traceIds.includes(record.correlationTraceId) || traceIds.includes(record.wireTraceId)),
    );
  }
}
