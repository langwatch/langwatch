import { createTenantId } from "@langwatch/eventing";
import type { CanonicalLogRecord } from "@langwatch/log-contract";
import { describe, expect, it, vi } from "vitest";

import { ErasedTraces } from "../../__tests__/support/erased-traces.fixture.ts";
import { CanonicalLogRecordStore } from "../../eventing/canonical-log-record.store.ts";
import { LogErasedTraceService } from "../../services/log-erased-trace.service.ts";
import { LogTraceErasureService } from "../../services/log-trace-erasure.service.ts";
import type { CanonicalLogRecordAppendRepository } from "../canonical-log-record-append.repository.ts";

describe("CanonicalLogRecordStore", () => {
  it("delegates a projection batch as one repository operation", async () => {
    const ensureLogRecord = vi.fn(async () => undefined);
    const ensureLogRecords = vi.fn(async () => undefined);
    const repository = {
      ensureLogRecord,
      ensureLogRecords,
      findRecordIdsOfTraces: async () => [],
      eraseTraces: async () => {},
    } satisfies CanonicalLogRecordAppendRepository;
    const ofNoTrace = { tenantId: "project_test", correlationTraceId: "", wireTraceId: "" };
    const records = [
      { ...ofNoTrace, recordId: "a".repeat(64) },
      { ...ofNoTrace, recordId: "b".repeat(64) },
    ] as CanonicalLogRecord[];
    const erasedTraces = LogErasedTraceService.create({ traces: new ErasedTraces().api });

    await CanonicalLogRecordStore.create({
      repository,
      defaultRetentionDays: 49,
      erasedTraces,
      erasure: LogTraceErasureService.create({ rows: repository }),
    }).bulkAppend(records, {
      tenantId: createTenantId("project_test"),
      retentionPolicy: null,
    });

    expect(ensureLogRecords).toHaveBeenCalledOnce();
    expect(ensureLogRecords).toHaveBeenCalledWith(records, 49);
    expect(ensureLogRecord).not.toHaveBeenCalled();
  });
});
