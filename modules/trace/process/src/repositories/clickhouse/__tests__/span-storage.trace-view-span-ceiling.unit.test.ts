/**
 * @vitest-environment node
 * Spec: modules/trace/specs/trace-view-full-span-read.feature (langwatch/tasks#325).
 */
import { AuthorizedClickHouse } from "@langwatch/clickhouse-client";
import {
  idIndexedClientDouble,
  type ScriptedStatements,
} from "@langwatch/clickhouse-client/testing";
import { describe, expect, it, vi } from "vitest";

import { ownProof } from "../../../__tests__/support/authorization-proofs.fixture.ts";
import { SpanStorageService } from "../../../features/read/services/trace-span-storage-read.service.ts";
import { MAX_DERIVATION_SPANS, MAX_TRACE_VIEW_SPAN_ROWS } from "../../span-storage.repository.ts";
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

/** A ClickHouse holding `count` spans of one trace that honours the statement's LIMIT. */
function traceOf(count: number) {
  const rows = Array.from({ length: count }, (_, i) => storedRow(i));
  const limits: unknown[] = [];
  const execute = vi.fn<ScriptedStatements["execute"]>(async (request) => {
    const params = request.params ?? {};
    if (request.sql.includes("occurredAtMs")) return { rows: [{ occurredAtMs: SPAN_MS }] };
    if (!request.sql.includes("LIMIT {limit:UInt32}")) return { rows: [] };
    limits.push(params.limit);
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
  return { repository, service: SpanStorageService.create({ repository }), limits };
}

const read = { authorization, traceId: "trace-1", occurredAtMs: SPAN_MS, reads: "spans" as const };

describe("the full span read behind the trace views", () => {
  describe("given a trace with more spans than the read-time derivation ceiling", () => {
    const count = MAX_DERIVATION_SPANS + 88;

    /** @scenario A trace larger than the derivation ceiling is read whole */
    it("returns every span through the span read service and the normalised read", async () => {
      const { service, repository } = traceOf(count);

      expect(await service.getSpansByTraceId(read)).toHaveLength(count);
      expect(await repository.findNormalizedSpansByTraceId(read)).toHaveLength(count);
    });
  });

  describe("given a trace with more spans than the full span read ceiling", () => {
    const count = MAX_TRACE_VIEW_SPAN_ROWS + 1;

    /** @scenario A trace larger than the full span read ceiling is cut at that ceiling */
    it("asks ClickHouse for the ceiling and returns that many spans, earliest first", async () => {
      const { service, limits } = traceOf(count);

      const spans = await service.getSpansByTraceId(read);

      expect(limits).toEqual([MAX_TRACE_VIEW_SPAN_ROWS]);
      expect(spans).toHaveLength(MAX_TRACE_VIEW_SPAN_ROWS);
      expect(spans[0]?.span_id).toBe("span-0");
      expect(spans.at(-1)?.span_id).toBe(`span-${MAX_TRACE_VIEW_SPAN_ROWS - 1}`);
    });

    /** @scenario A caller's own limit can lower the ceiling but never raise it */
    it("takes a lower caller limit and clamps a higher one to the ceiling", async () => {
      const { repository, limits } = traceOf(count);

      await repository.findSpansByTraceId({ ...read, limit: 50 });
      await repository.findNormalizedSpansByTraceId({ ...read, limit: 50 });
      await repository.findSpansByTraceId({ ...read, limit: MAX_TRACE_VIEW_SPAN_ROWS * 2 });
      await repository.findNormalizedSpansByTraceId({
        ...read,
        limit: MAX_TRACE_VIEW_SPAN_ROWS * 2,
      });

      expect(limits).toEqual([50, 50, MAX_TRACE_VIEW_SPAN_ROWS, MAX_TRACE_VIEW_SPAN_ROWS]);
    });
  });
});
