import type { CanonicalLogRecord } from "@langwatch/log-contract";

/** Write-only: the pipeline appends canonical records here; trace owns the reads. */
export abstract class CanonicalLogRecordAppendRepository {
  abstract ensureLogRecord(record: CanonicalLogRecord, retentionDays?: number): Promise<void>;

  abstract ensureLogRecords(records: CanonicalLogRecord[], retentionDays?: number): Promise<void>;

  /** The ids of these traces' log records: each is its own aggregate in the event log. */
  abstract findRecordIdsOfTraces(input: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<string[]>;

  /** Deletes every log record of these traces on the tenant (ADR-217). */
  abstract eraseTraces(input: { tenantId: string; traceIds: readonly string[] }): Promise<void>;
}
