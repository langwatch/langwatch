import type { AppendStore, BulkAppendContext, ProjectionStoreContext } from "@langwatch/eventing";
import type { CanonicalLogRecord } from "@langwatch/log-contract";

import type { CanonicalLogRecordAppendRepository } from "../repositories/canonical-log-record-append.repository.ts";
import type { LogErasedTraceService } from "../services/log-erased-trace.service.ts";
import type { LogTraceErasureService } from "../services/log-trace-erasure.service.ts";

interface CanonicalLogRecordStoreDeps {
  repository: CanonicalLogRecordAppendRepository;
  defaultRetentionDays: number;
  erasedTraces: Pick<LogErasedTraceService, "withoutErased">;
  erasure: Pick<LogTraceErasureService, "eraseRecordEvents">;
}

/**
 * Stores the records. One still queued when its trace was erased gets no row, and its event,
 * which the erasure could not find without one, is erased here (ADR-217 §9).
 */
export class CanonicalLogRecordStore implements AppendStore<CanonicalLogRecord> {
  private constructor(private readonly deps: CanonicalLogRecordStoreDeps) {}

  static create(deps: CanonicalLogRecordStoreDeps): CanonicalLogRecordStore {
    return new CanonicalLogRecordStore(deps);
  }

  async append(record: CanonicalLogRecord, context: ProjectionStoreContext): Promise<void> {
    for (const kept of await this.#keep([record])) {
      await this.deps.repository.ensureLogRecord(
        kept,
        context.retentionPolicy?.traces ?? this.deps.defaultRetentionDays,
      );
    }
  }

  async bulkAppend(records: CanonicalLogRecord[], context: BulkAppendContext): Promise<void> {
    const kept = await this.#keep(records);
    if (kept.length === 0) return;
    await this.deps.repository.ensureLogRecords(
      kept,
      context.retentionPolicy?.traces ?? this.deps.defaultRetentionDays,
    );
  }

  async #keep(records: CanonicalLogRecord[]): Promise<CanonicalLogRecord[]> {
    const kept = await this.deps.erasedTraces.withoutErased(records, (record) => record);
    if (kept.length === records.length) return kept;
    const keeps = new Set(kept);
    const late = records.filter((record) => !keeps.has(record));
    for (const tenantId of new Set(late.map((record) => record.tenantId))) {
      const recordIds = late.flatMap((record) =>
        record.tenantId === tenantId ? [record.recordId] : [],
      );
      await this.deps.erasure.eraseRecordEvents({ tenantId, recordIds });
    }
    return kept;
  }
}
