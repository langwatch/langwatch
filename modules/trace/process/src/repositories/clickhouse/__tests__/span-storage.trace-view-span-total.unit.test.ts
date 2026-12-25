/**
 * @vitest-environment node
 * Spec: modules/trace/specs/trace-view-span-read-cut.feature (langwatch/tasks#325).
 */
import { AuthorizedClickHouse } from "@langwatch/clickhouse-client";
import {
  idIndexedClientDouble,
  type ScriptedStatements,
} from "@langwatch/clickhouse-client/testing";
import { describe, expect, it, vi } from "vitest";

import { ownProof } from "../../../__tests__/support/authorization-proofs.fixture.ts";
import { SpanStorageService } from "../../../features/read/services/trace-span-storage-read.service.ts";
import { spanReadTruncationOf } from "../../../rules/trace-span-read-limits.rules.ts";
import { MAX_DERIVATION_SPANS } from "../../span-storage.repository.ts";
import { TRACE_ID_INDEXES } from "../clickhouse.trace-id-indexes.database.ts";
import { SpanStorageClickHouseRepository } from "../span-storage.repository.ts";

const SPAN_MS = 1_700_000_000_000;
const authorization = ownProof({ projectId: "project-1" });

function storedRow(i: number): Record<string, unknown> {
  return {
    SpanId: `span-${i}`,
    TraceId: "trace-1",
    TenantId: "project-1",
    ParentSpanId: null,
    ParentTraceId: null,
    ParentIsRemote: null,
    Sampled: true,
    StartTimeMs: SPAN_MS + i,
    EndTimeMs: SPAN_MS + i + 1,
    DurationMs: 1,
    SpanName: `step ${i}`,
    SpanKind: 1,
    ResourceAttributes: {},
    SpanAttributes: {},
    StatusCode: 1,
    StatusMessage: null,
    ScopeName: null,
    ScopeVersion: null,
    Cost: null,
    NonBilledCost: null,
  };
}

/** A ClickHouse holding `count` spans of one trace: honours the read's LIMIT, answers the count. */
function traceOf(count: number) {
  const rows = Array.from({ length: count }, (_, i) => storedRow(i));
  const statements: string[] = [];
  const execute = vi.fn<ScriptedStatements["execute"]>(async (request) => {
    const params = request.params ?? {};
    if (request.sql.includes("occurredAtMs")) return { rows: [{ occurredAtMs: SPAN_MS }] };
    if (request.sql.includes("AS Total")) {
      statements.push("count");
      return { rows: [{ Total: String(count) }] };
    }
    if (!request.sql.includes("LIMIT {limit:UInt32}")) return { rows: [] };
    statements.push("spans");
    return { rows: typeof params.limit === "number" ? rows.slice(0, params.limit) : rows };
  });
  const repository = SpanStorageClickHouseRepository.create({
    resolveClient: async () => {
      throw new Error("this read writes nothing");
    },
    clickhouse: new AuthorizedClickHouse({
      resolveClient: async () =>
        idIndexedClientDouble({ indexes: TRACE_ID_INDEXES, driver: { execute } }),
    }),
  });
  return { service: SpanStorageService.create({ repository }), statements };
}

const read = { authorization, traceId: "trace-1", occurredAtMs: SPAN_MS, reads: "spans" as const };

describe("the span read behind the trace views, with the trace's total", () => {
  describe("given a trace holding exactly as many spans as the read's ceiling", () => {
    /** @scenario "A trace that fits the span read is not marked as cut" */
    it("returns every span with a total equal to them, so no cut is reported", async () => {
      const { service } = traceOf(MAX_DERIVATION_SPANS);

      const { spans, total } = await service.getSpansWithTotalByTraceId(read);

      expect(spans).toHaveLength(MAX_DERIVATION_SPANS);
      expect(total).toBe(MAX_DERIVATION_SPANS);
      expect(spanReadTruncationOf({ shown: spans.length, total })).toBeNull();
    });
  });

  describe("given a trace holding fewer spans than the read's ceiling", () => {
    /** @scenario "A trace that fits the span read is not marked as cut" */
    it("sends no count statement: the read itself is the total", async () => {
      const { service, statements } = traceOf(40);

      const { total } = await service.getSpansWithTotalByTraceId(read);

      expect(total).toBe(40);
      expect(statements).toEqual(["spans"]);
    });
  });

  describe.each([MAX_DERIVATION_SPANS + 1, 4000])(
    "given a trace holding %i spans, more than the read's ceiling",
    (count) => {
      /** @scenario "A trace larger than the span read says how many spans it holds" */
      it("returns the first spans at the ceiling and the trace's true total", async () => {
        const { service, statements } = traceOf(count);

        const { spans, total } = await service.getSpansWithTotalByTraceId(read);

        expect(spans).toHaveLength(MAX_DERIVATION_SPANS);
        expect(spans[0]?.span_id).toBe("span-0");
        expect(total).toBe(count);
        expect(spanReadTruncationOf({ shown: spans.length, total })).toEqual({
          shownSpanCount: MAX_DERIVATION_SPANS,
          totalSpanCount: count,
        });
        expect(statements).toEqual(["spans", "count"]);
      });
    },
  );

  describe("given a trace larger than the read's ceiling, read the old way", () => {
    /** @scenario "The old span read answers as before for one release" */
    it("still returns a bare list cut at the ceiling and counts nothing", async () => {
      const { service, statements } = traceOf(MAX_DERIVATION_SPANS + 88);

      const spans = await service.getSpansByTraceId(read);

      expect(Array.isArray(spans)).toBe(true);
      expect(spans).toHaveLength(MAX_DERIVATION_SPANS);
      expect(statements).toEqual(["spans"]);
    });
  });
});
