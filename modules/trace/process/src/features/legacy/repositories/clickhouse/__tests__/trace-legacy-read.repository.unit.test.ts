import { HandledError } from "@langwatch/handled-error";
import type { Protections, GetAllTracesForProjectInput } from "@langwatch/trace-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TraceCanonicalisationService } from "#features/derivation/services/trace-canonicalisation.service";

import { ownProof } from "../../../../../__tests__/support/authorization-proofs.fixture.ts";
import { mappedLegacyRead } from "./support/legacy-trace-mapping.support.ts";

const OWN_READ = ownProof({ projectId: "proj_123" });

// ---------------------------------------------------------------------------
// Hoisted mocks
// ---------------------------------------------------------------------------
const { mockClickHouseQuery, mockPrismaFindUnique } = vi.hoisted(() => ({
  mockClickHouseQuery: vi.fn(),
  mockPrismaFindUnique: vi.fn(),
}));

// Tenant-keyed connection supplied to the suite as a CONSTRUCTOR argument; fake sits where
// every other dependency of the read does, not in platform application's singleton.
const testResolveClickHouseClient = () => Promise.resolve({ query: mockClickHouseQuery } as never);

vi.mock("langwatch", () => ({
  getLangWatchTracer: () => ({
    withActiveSpan: (_name: string, ...args: unknown[]) => {
      const fn = args.length === 1 ? args[0] : args[1];
      const span = { setAttribute: () => {} };
      return (fn as (span: { setAttribute: () => void }) => Promise<unknown>)(span);
    },
  }),
}));

// Stub the filter module to return empty conditions
vi.mock("~/server/filters/clickhouse", () => ({
  generateClickHouseFilterConditions: () => ({
    conditions: [],
    params: {},
    hasUnsupportedFilters: false,
  }),
}));

describe("TraceLegacyReadClickHouseRepository", () => {
  const traceCanonicalisation = TraceCanonicalisationService.create();
  const protections: Protections = {
    canSeeCosts: true,
    canSeePiiData: true,
    canSeeTopics: true,
  } as Protections;

  const baseInput = {
    projectId: "proj_123",
    startDate: Date.now() - 86400000,
    endDate: Date.now(),
    pageSize: 2,
  } as GetAllTracesForProjectInput;

  // A minimal trace summary row from ClickHouse
  const makeSummaryRow = (traceId: string) => ({
    ts_TraceId: traceId,
    ts_SpanCount: 1,
    ts_TotalDurationMs: 100,
    ts_ComputedIOSchemaVersion: 1,
    ts_ComputedInput: '{"type":"text","value":"hello"}',
    ts_ComputedOutput: '{"type":"text","value":"world"}',
    ts_TimeToFirstTokenMs: 10,
    ts_TimeToLastTokenMs: 90,
    ts_TokensPerSecond: 5,
    ts_ContainsErrorStatus: false,
    ts_ContainsOKStatus: true,
    ts_ErrorMessage: "",
    ts_Models: ["gpt-4"],
    ts_TotalCost: 0.01,
    ts_NonBilledCost: null,
    ts_TokensEstimated: false,
    ts_TotalPromptTokenCount: 10,
    ts_TotalCompletionTokenCount: 20,
    ts_RootSpanType: null as string | null,
    ts_TopicId: "",
    ts_SubTopicId: "",
    ts_HasAnnotation: false,
    ts_AnnotationIds: [],
    ts_Attributes: {},
    ts_OccurredAt: Date.now(),
    ts_CreatedAt: Date.now(),
    ts_UpdatedAt: Date.now(),
  });

  // A minimal span row from ClickHouse stored_spans table
  const makeSpanRow = (traceId: string, spanId: string) => ({
    SpanId: spanId,
    TraceId: traceId,
    TenantId: "proj_123",
    ParentSpanId: null,
    ParentTraceId: null,
    ParentIsRemote: null,
    Sampled: true,
    StartTimeMs: Date.now(),
    EndTime: Date.now() + 100,
    DurationMs: 100,
    SpanName: "test-span",
    SpanKind: 1,
    ResourceAttributes: {},
    SpanAttributes: {},
    StatusCode: 1,
    StatusMessage: "",
    ScopeName: "test",
    ScopeVersion: "1.0",
    Events_Timestamp: [],
    Events_Name: [],
    Events_Attributes: [],
    Links_TraceId: [],
    Links_SpanId: [],
    Links_Attributes: [],
  });

  beforeEach(async () => {
    vi.clearAllMocks();

    mockPrismaFindUnique.mockResolvedValue({});
  });

  describe("getAllTracesForProject()", () => {
    // Helper: set up the standard 4-mock sequence for fetchTracesWithPagination
    // count → IDs → data → evaluations
    const setupStandardMocks = (traceIds: string[]) => {
      const summaryRows = traceIds.map((id) => makeSummaryRow(id));
      const idRows = traceIds.map((id) => ({ TraceId: id }));
      mockClickHouseQuery
        .mockResolvedValueOnce({
          json: () => Promise.resolve([{ total: String(traceIds.length) }]),
        })
        .mockResolvedValueOnce({
          json: () => Promise.resolve(idRows),
        })
        .mockResolvedValueOnce({
          json: () => Promise.resolve(summaryRows),
        })
        .mockResolvedValueOnce({
          json: () => Promise.resolve([]),
        });
    };

    describe("when includeSpans is false or not provided", () => {
      it("returns traces with empty spans", async () => {
        setupStandardMocks(["trace-1"]);

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        const result = await service.listAllTracesForProject(baseInput, protections, {
          ownRead: OWN_READ,
        });

        expect(result).not.toBeNull();
        const traces = result!.groups.flat();
        expect(traces).toHaveLength(1);
        expect(traces[0]!.spans).toEqual([]);
      });
    });

    describe("when the search hides tool calls and asks for no spans", () => {
      const toolsHidden = {
        ...protections,
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
        contentCategories: {
          input: { canSee: true, restrictVisibleTo: null },
          output: { canSee: true, restrictVisibleTo: null },
          system: { canSee: true, restrictVisibleTo: null },
          tools: { canSee: false, restrictVisibleTo: "Admins" },
        },
      } as Protections;

      /** @scenario "A trace search without spans hides a tool-rooted trace's input and output" */
      it("selects the root span type and hides a tool-rooted trace's input and output", async () => {
        setupStandardMocks(["trace-1"]);
        const summaryRow = { ...makeSummaryRow("trace-1"), ts_RootSpanType: "tool" };
        mockClickHouseQuery.mockReset();
        mockClickHouseQuery
          .mockResolvedValueOnce({ json: () => Promise.resolve([{ total: "1" }]) })
          .mockResolvedValueOnce({ json: () => Promise.resolve([{ TraceId: "trace-1" }]) })
          .mockResolvedValueOnce({ json: () => Promise.resolve([summaryRow]) })
          .mockResolvedValueOnce({ json: () => Promise.resolve([]) });
        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        const result = await service.listAllTracesForProject(baseInput, toolsHidden, {
          ownRead: OWN_READ,
        });

        const summaryQuery = mockClickHouseQuery.mock.calls[2]![0].query as string;
        expect(summaryQuery).toContain("ts.RootSpanType AS ts_RootSpanType");
        const trace = result!.groups.flat()[0]!;
        expect(trace.input).toEqual({ value: "[REDACTED] (visible to Admins)" });
        expect(trace.output).toEqual({ value: "[REDACTED] (visible to Admins)" });
      });

      /** @scenario "A trace search without spans hides a tool-rooted trace's input and output" */
      it("refuses a summary row that does not carry the root span type", async () => {
        const { ts_RootSpanType: _dropped, ...withoutRootSpanType } = makeSummaryRow("trace-1");
        mockClickHouseQuery
          .mockResolvedValueOnce({ json: () => Promise.resolve([{ total: "1" }]) })
          .mockResolvedValueOnce({ json: () => Promise.resolve([{ TraceId: "trace-1" }]) })
          .mockResolvedValueOnce({ json: () => Promise.resolve([withoutRootSpanType]) });
        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        await expect(
          service.listAllTracesForProject(baseInput, toolsHidden, { ownRead: OWN_READ }),
        ).rejects.toThrow(/ts_RootSpanType/);
      });
    });

    describe("when traceIds is provided", () => {
      it("includes TraceId IN clause in the queries", async () => {
        setupStandardMocks(["trace-A"]);

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        const inputWithTraceIds = {
          ...baseInput,
          traceIds: ["trace-A", "trace-B"],
        } as GetAllTracesForProjectInput;

        const result = await service.listAllTracesForProject(inputWithTraceIds, protections, {
          ownRead: OWN_READ,
        });

        expect(result).not.toBeNull();

        // Verify the count query (1st call) contains the TraceId IN clause
        const countCall = mockClickHouseQuery.mock.calls[0]!;
        expect(countCall[0].query).toContain("ts.TraceId IN ({traceIds:Array(String)})");
        expect(countCall[0].query_params.traceIds).toEqual(["trace-A", "trace-B"]);

        // Verify the IDs query (2nd call) contains the TraceId IN clause
        const dataCall = mockClickHouseQuery.mock.calls[1]!;
        expect(dataCall[0].query).toContain("ts.TraceId IN ({traceIds:Array(String)})");
        expect(dataCall[0].query_params.traceIds).toEqual(["trace-A", "trace-B"]);
      });

      it("returns only matching traces", async () => {
        setupStandardMocks(["trace-A"]);

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        const inputWithTraceIds = {
          ...baseInput,
          traceIds: ["trace-A"],
        } as GetAllTracesForProjectInput;

        const result = await service.listAllTracesForProject(inputWithTraceIds, protections, {
          ownRead: OWN_READ,
        });

        expect(result).not.toBeNull();
        const traces = result!.groups.flat();
        expect(traces).toHaveLength(1);
        expect(traces[0]!.trace_id).toBe("trace-A");
      });
    });

    describe("when traceIds is undefined", () => {
      it("does not include TraceId IN clause in the queries", async () => {
        setupStandardMocks(["trace-1"]);

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        const result = await service.listAllTracesForProject(baseInput, protections, {
          ownRead: OWN_READ,
        });

        expect(result).not.toBeNull();

        // Verify neither the count nor data query contains the TraceId IN clause
        const countCall = mockClickHouseQuery.mock.calls[0]!;
        expect(countCall[0].query).not.toContain("ts.TraceId IN ({traceIds:Array(String)})");

        const dataCall = mockClickHouseQuery.mock.calls[1]!;
        expect(dataCall[0].query).not.toContain("ts.TraceId IN ({traceIds:Array(String)})");
      });
    });

    describe("given a scrollId pagination cursor", () => {
      const cursorTimestamp = 1700000000000;
      const cursorTraceId = "trace-cursor";

      /** Builds a valid base64-encoded scrollId cursor */
      const makeScrollId = (overrides: Record<string, unknown> = {}) =>
        Buffer.from(
          JSON.stringify({
            lastTimestamp: cursorTimestamp,
            lastTraceId: cursorTraceId,
            sortDirection: "desc",
            pageSize: baseInput.pageSize,
            ...overrides,
          }),
        ).toString("base64");

      const setupMocksForCursorTest = () => {
        setupStandardMocks(["trace-1"]);
      };

      describe("when scrollId is passed via options", () => {
        it("applies keyset pagination from options.scrollId", async () => {
          setupMocksForCursorTest();
          const scrollId = makeScrollId();

          const service = mappedLegacyRead({
            resolveClickHouseClient: testResolveClickHouseClient,
            traceCanonicalisation,
          });

          const result = await service.listAllTracesForProject(baseInput, protections, {
            scrollId,
            ownRead: OWN_READ,
          });

          expect(result).not.toBeNull();

          // The data query (2nd call) includes the keyset cursor condition on deduped values
          const dataCall = mockClickHouseQuery.mock.calls[1]!;
          expect(dataCall[0].query).toContain(
            "(toUnixTimestamp64Milli(ts.OccurredAt), ts.TraceId) <",
          );
          expect(dataCall[0].query_params.lastTimestamp).toBe(cursorTimestamp);
          expect(dataCall[0].query_params.lastTraceId).toBe(cursorTraceId);
        });
      });

      describe("when scrollId is only in input (not options)", () => {
        it("ignores input.scrollId and does not apply cursor", async () => {
          setupMocksForCursorTest();
          const scrollId = makeScrollId();

          const service = mappedLegacyRead({
            resolveClickHouseClient: testResolveClickHouseClient,
            traceCanonicalisation,
          });

          const inputWithScrollId = {
            ...baseInput,
            scrollId,
          } as GetAllTracesForProjectInput;

          const result = await service.listAllTracesForProject(inputWithScrollId, protections, {
            ownRead: OWN_READ,
          });

          expect(result).not.toBeNull();

          // input.scrollId is ignored — only options.scrollId is read
          const dataCall = mockClickHouseQuery.mock.calls[1]!;
          expect(dataCall[0].query).not.toContain(
            "(toUnixTimestamp64Milli(ts.OccurredAt), ts.TraceId) <",
          );
          expect(dataCall[0].query).not.toContain(
            "(toUnixTimestamp64Milli(ts.OccurredAt), ts.TraceId) >",
          );
        });
      });

      describe("when no scrollId is provided", () => {
        it("does not apply keyset cursor condition", async () => {
          setupMocksForCursorTest();

          const service = mappedLegacyRead({
            resolveClickHouseClient: testResolveClickHouseClient,
            traceCanonicalisation,
          });

          const result = await service.listAllTracesForProject(baseInput, protections, {
            ownRead: OWN_READ,
          });

          expect(result).not.toBeNull();

          // The data query (2nd call) must NOT contain cursor condition
          const dataCall = mockClickHouseQuery.mock.calls[1]!;
          expect(dataCall[0].query).not.toContain(
            "(toUnixTimestamp64Milli(ts.OccurredAt), ts.TraceId) <",
          );
          expect(dataCall[0].query).not.toContain(
            "(toUnixTimestamp64Milli(ts.OccurredAt), ts.TraceId) >",
          );
        });
      });

      describe("when scrollId is malformed base64", () => {
        it("falls back to no cursor", async () => {
          setupMocksForCursorTest();

          const service = mappedLegacyRead({
            resolveClickHouseClient: testResolveClickHouseClient,
            traceCanonicalisation,
          });

          const result = await service.listAllTracesForProject(baseInput, protections, {
            scrollId: "not-valid-base64!!!",
            ownRead: OWN_READ,
          });

          expect(result).not.toBeNull();

          // The data query (2nd call) must NOT contain cursor condition
          const dataCall = mockClickHouseQuery.mock.calls[1]!;
          expect(dataCall[0].query).not.toContain(
            "(toUnixTimestamp64Milli(ts.OccurredAt), ts.TraceId) <",
          );
          expect(dataCall[0].query).not.toContain(
            "(toUnixTimestamp64Milli(ts.OccurredAt), ts.TraceId) >",
          );
        });
      });

      describe("when scrollId has mismatched sortDirection", () => {
        it("discards the cursor and paginates from the beginning", async () => {
          setupMocksForCursorTest();
          // baseInput defaults to desc (or undefined which defaults to desc)
          // Build a cursor with "asc" sortDirection to trigger mismatch
          const scrollId = makeScrollId({ sortDirection: "asc" });

          const service = mappedLegacyRead({
            resolveClickHouseClient: testResolveClickHouseClient,
            traceCanonicalisation,
          });

          const result = await service.listAllTracesForProject(baseInput, protections, {
            scrollId,
            ownRead: OWN_READ,
          });

          expect(result).not.toBeNull();

          const dataCall = mockClickHouseQuery.mock.calls[1]!;
          expect(dataCall[0].query).not.toContain(
            "(toUnixTimestamp64Milli(ts.OccurredAt), ts.TraceId) <",
          );
          expect(dataCall[0].query).not.toContain(
            "(toUnixTimestamp64Milli(ts.OccurredAt), ts.TraceId) >",
          );
        });
      });

      describe("when scrollId has mismatched pageSize", () => {
        it("discards the cursor and paginates from the beginning", async () => {
          setupMocksForCursorTest();
          // baseInput.pageSize is 2, build cursor with pageSize 10
          const scrollId = makeScrollId({ pageSize: 10 });

          const service = mappedLegacyRead({
            resolveClickHouseClient: testResolveClickHouseClient,
            traceCanonicalisation,
          });

          const result = await service.listAllTracesForProject(baseInput, protections, {
            scrollId,
            ownRead: OWN_READ,
          });

          expect(result).not.toBeNull();

          const dataCall = mockClickHouseQuery.mock.calls[1]!;
          expect(dataCall[0].query).not.toContain(
            "(toUnixTimestamp64Milli(ts.OccurredAt), ts.TraceId) <",
          );
          expect(dataCall[0].query).not.toContain(
            "(toUnixTimestamp64Milli(ts.OccurredAt), ts.TraceId) >",
          );
        });
      });

      describe.each([
        ["a different date axis", { dateField: "updated" }],
        ["a non-integer scrollStart", { scrollStart: 1.5 }],
        ["a non-positive scrollStart", { scrollStart: 0 }],
      ])("when scrollId carries %s", (_label, overrides) => {
        it("discards the cursor and paginates from the beginning", async () => {
          setupMocksForCursorTest();
          const service = mappedLegacyRead({
            resolveClickHouseClient: testResolveClickHouseClient,
            traceCanonicalisation,
          });

          await service.listAllTracesForProject(baseInput, protections, {
            scrollId: makeScrollId(overrides),
            ownRead: OWN_READ,
          });

          const dataCall = mockClickHouseQuery.mock.calls[1]!;
          expect(dataCall[0].query).not.toContain("ts.TraceId) <");
          expect(dataCall[0].query).not.toContain("ts.TraceId) >");
        });
      });
    });

    describe("given a page of results", () => {
      const listPage = async (traceIds: string[]) => {
        setupStandardMocks(traceIds);
        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });
        return service.listAllTracesForProject(baseInput, protections, { ownRead: OWN_READ });
      };

      describe("when the page is full", () => {
        it("mints a scrollId seeking past the last trace on the occurred axis", async () => {
          const result = await listPage(["trace-1", "trace-2"]);

          expect(result.scrollId).toBeDefined();
          const cursor = JSON.parse(Buffer.from(result.scrollId ?? "", "base64").toString("utf-8"));
          expect(cursor).toMatchObject({
            lastTraceId: "trace-2",
            pageSize: 2,
            sortDirection: "desc",
            dateField: "occurred",
          });
          expect(cursor).not.toHaveProperty("scrollStart");
          expect(result).not.toHaveProperty("updatedThrough");
        });
      });

      describe("when the page is short", () => {
        it("mints no scrollId", async () => {
          const result = await listPage(["trace-1"]);

          expect(result.scrollId).toBeUndefined();
        });
      });
    });

    const setupMocksForQueryTest = () => {
      setupStandardMocks(["trace-1"]);
    };

    describe("when query is provided", () => {
      it("includes LIKE clause in count query", async () => {
        setupMocksForQueryTest();

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        await service.listAllTracesForProject(
          { ...baseInput, query: "Hello World" } as GetAllTracesForProjectInput,
          protections,
          { ownRead: OWN_READ },
        );

        const countCall = mockClickHouseQuery.mock.calls[0]!;
        expect(countCall[0].query).toContain(
          "lower(ifNull(ts.ComputedInput, '')) LIKE {searchQuery:String}",
        );
        expect(countCall[0].query).toContain(
          "lower(ifNull(ts.ComputedOutput, '')) LIKE {searchQuery:String}",
        );
      });

      it("includes LIKE clause in data query", async () => {
        setupMocksForQueryTest();

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        await service.listAllTracesForProject(
          { ...baseInput, query: "Hello World" } as GetAllTracesForProjectInput,
          protections,
          { ownRead: OWN_READ },
        );

        const dataCall = mockClickHouseQuery.mock.calls[1]!;
        expect(dataCall[0].query).toContain(
          "lower(ifNull(ts.ComputedInput, '')) LIKE {searchQuery:String}",
        );
        expect(dataCall[0].query).toContain(
          "lower(ifNull(ts.ComputedOutput, '')) LIKE {searchQuery:String}",
        );
      });

      it("lowercases and wraps query param with wildcards", async () => {
        setupMocksForQueryTest();

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        await service.listAllTracesForProject(
          { ...baseInput, query: "Hello World" } as GetAllTracesForProjectInput,
          protections,
          { ownRead: OWN_READ },
        );

        const countCall = mockClickHouseQuery.mock.calls[0]!;
        expect(countCall[0].query_params.searchQuery).toBe("%hello world%");
      });

      it("escapes wildcard characters in query", async () => {
        setupMocksForQueryTest();

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        await service.listAllTracesForProject(
          {
            ...baseInput,
            query: "100% success_rate",
          } as GetAllTracesForProjectInput,
          protections,
          { ownRead: OWN_READ },
        );

        const countCall = mockClickHouseQuery.mock.calls[0]!;
        expect(countCall[0].query_params.searchQuery).toBe("%100\\% success\\_rate%");
      });

      // Issue #6356: a tool or agent identifier usually lives on the span
      // name, not in the captured I/O, so free text has to reach the trace
      // name and the span names as well.
      it.each([
        ["count", 0],
        ["data", 1],
      ])("searches the trace name in the %s query", async (_label, callIdx) => {
        setupMocksForQueryTest();

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        await service.listAllTracesForProject(
          { ...baseInput, query: "codex" } as GetAllTracesForProjectInput,
          protections,
          { ownRead: OWN_READ },
        );

        const call = mockClickHouseQuery.mock.calls[callIdx as number]!;
        expect(call[0].query).toContain(
          "lower(ifNull(ts.TraceName, '')) LIKE {searchQuery:String}",
        );
      });

      it.each([
        ["count", 0],
        ["data", 1],
      ])("searches span names in the %s query", async (_label, callIdx) => {
        setupMocksForQueryTest();

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        await service.listAllTracesForProject(
          { ...baseInput, query: "codex" } as GetAllTracesForProjectInput,
          protections,
          { ownRead: OWN_READ },
        );

        const sql = mockClickHouseQuery.mock.calls[callIdx as number]![0].query;
        expect(sql).toContain("FROM stored_spans sp");
        expect(sql).toContain("lower(sp.SpanName) LIKE {searchQuery:String}");
        // Correlated on the outer row and bounded, so it prunes partitions
        // instead of cold-scanning every weekly partition.
        expect(sql).toContain("sp.TraceId = ts.TraceId");
        expect(sql).toContain("sp.StartTime >= fromUnixTimestamp64Milli({startDate:UInt64})");
      });

      it("ORs the name branches with the IO branches rather than replacing them", async () => {
        setupMocksForQueryTest();

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        await service.listAllTracesForProject(
          { ...baseInput, query: "codex" } as GetAllTracesForProjectInput,
          protections,
          { ownRead: OWN_READ },
        );

        const sql = mockClickHouseQuery.mock.calls[0]![0].query;
        expect(sql).toContain("lower(ifNull(ts.ComputedInput, ''))");
        expect(sql).toContain("lower(ifNull(ts.ComputedOutput, ''))");
        expect(sql).toContain("lower(ifNull(ts.TraceName, ''))");
        expect(sql).toContain("lower(sp.SpanName)");

        // Presence alone would pass just as happily if the branches were
        // AND-joined, which is the actual regression to fear: an AND of four
        // substring tests matches nothing. Pin the join operator. The slice
        // stops at EXISTS so the span subquery's own internal ANDs (its tenant,
        // trace and time predicates) stay out of the assertion.
        const columnBranches = sql.slice(
          sql.indexOf("lower(ifNull(ts.ComputedInput, ''))"),
          sql.indexOf("EXISTS ("),
        );
        expect(columnBranches).toContain(" OR ");
        expect(columnBranches).not.toContain(" AND ");
        // ...and the span branch is OR-ed onto them, not AND-ed.
        expect(sql).toContain("OR EXISTS (");
      });

      // The 3-char floor exists because the ngrambf_v1 skip indexes are
      // n=3; adding name branches must not start issuing queries below it.
      it("still no-ops below the three-character floor", async () => {
        setupMocksForQueryTest();

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        await service.listAllTracesForProject(
          { ...baseInput, query: "co" } as GetAllTracesForProjectInput,
          protections,
          { ownRead: OWN_READ },
        );

        const call = mockClickHouseQuery.mock.calls[0]!;
        expect(call[0].query_params.searchQuery).toBeUndefined();
        expect(call[0].query).not.toContain("lower(sp.SpanName)");
      });

      // The privacy-relevant asymmetry in this change: the two Computed*
      // branches stay gated on the I/O protections, while trace and span names
      // are operation names already visible in the list and so are searched
      // either way. Pin it so neither half drifts.
      it("drops a redacted IO column but keeps the name branches", async () => {
        setupMocksForQueryTest();

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        await service.listAllTracesForProject(
          { ...baseInput, query: "codex" } as GetAllTracesForProjectInput,
          { ...protections, canSeeCapturedOutput: false },
          { ownRead: OWN_READ },
        );

        const sql = mockClickHouseQuery.mock.calls[0]![0].query;
        expect(sql).not.toContain("lower(ifNull(ts.ComputedOutput, ''))");
        expect(sql).toContain("lower(ifNull(ts.ComputedInput, ''))");
        expect(sql).toContain("lower(ifNull(ts.TraceName, ''))");
        expect(sql).toContain("lower(sp.SpanName)");
      });
    });

    describe("when user cannot see input or output", () => {
      it("returns empty results when searching without I/O access", async () => {
        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        const result = await service.listAllTracesForProject(
          { ...baseInput, query: "hello" } as GetAllTracesForProjectInput,
          {
            canSeeCapturedInput: false,
            canSeeCapturedOutput: false,
          },
          { ownRead: OWN_READ },
        );

        expect(result!.groups).toEqual([]);
        expect(result!.totalHits).toBe(0);
        expect(mockClickHouseQuery).not.toHaveBeenCalled();
      });

      it("searches only output when input is hidden", async () => {
        setupMocksForQueryTest();

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        await service.listAllTracesForProject(
          { ...baseInput, query: "hello" } as GetAllTracesForProjectInput,
          {
            canSeeCapturedInput: false,
            canSeeCapturedOutput: true,
          },
          { ownRead: OWN_READ },
        );

        const countCall = mockClickHouseQuery.mock.calls[0]!;
        expect(countCall[0].query).toContain("lower(ifNull(ts.ComputedOutput, '')) LIKE");
        expect(countCall[0].query).not.toContain("ComputedInput");
      });

      it("searches only input when output is hidden", async () => {
        setupMocksForQueryTest();

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        await service.listAllTracesForProject(
          { ...baseInput, query: "hello" } as GetAllTracesForProjectInput,
          {
            canSeeCapturedInput: true,
            canSeeCapturedOutput: false,
          },
          { ownRead: OWN_READ },
        );

        const countCall = mockClickHouseQuery.mock.calls[0]!;
        expect(countCall[0].query).toContain("lower(ifNull(ts.ComputedInput, '')) LIKE");
        expect(countCall[0].query).not.toContain("ComputedOutput");
      });
    });

    describe("when query is too short", () => {
      it("does not include LIKE clause for queries under 3 characters", async () => {
        setupStandardMocks(["trace-1"]);

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        await service.listAllTracesForProject(
          { ...baseInput, query: "ab" } as GetAllTracesForProjectInput,
          protections,
          { ownRead: OWN_READ },
        );

        const countCall = mockClickHouseQuery.mock.calls[0]!;
        expect(countCall[0].query).not.toContain("LIKE");
        expect(countCall[0].query_params.searchQuery).toBeUndefined();
      });
    });

    describe("when query is undefined", () => {
      it("does not include LIKE clause in queries", async () => {
        setupStandardMocks(["trace-1"]);

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        const result = await service.listAllTracesForProject(baseInput, protections, {
          ownRead: OWN_READ,
        });

        expect(result).not.toBeNull();

        const countCall = mockClickHouseQuery.mock.calls[0]!;
        expect(countCall[0].query).not.toContain("LIKE");
        expect(countCall[0].query_params.searchQuery).toBeUndefined();

        const dataCall = mockClickHouseQuery.mock.calls[1]!;
        expect(dataCall[0].query).not.toContain("LIKE");
        expect(dataCall[0].query_params.searchQuery).toBeUndefined();
      });
    });

    describe("when ClickHouse MEMORY_LIMIT_EXCEEDED on summary query", () => {
      it("retries in smaller batches and returns all traces", async () => {
        const traceIds = Array.from({ length: 4 }, (_, i) => `trace-${i}`);
        const summaryRows = traceIds.map((id, i) => ({
          ...makeSummaryRow(id),
          ts_OccurredAt: Date.now() - i * 1000,
        }));
        const idRows = traceIds.map((id) => ({ TraceId: id }));

        // Batch size is 25, so 4 traces fit in one retry batch
        mockClickHouseQuery
          // count
          .mockResolvedValueOnce({
            json: () => Promise.resolve([{ total: String(traceIds.length) }]),
          })
          // IDs
          .mockResolvedValueOnce({
            json: () => Promise.resolve(idRows),
          })
          // summary — OOM
          .mockRejectedValueOnce(
            new Error(
              "Query memory limit exceeded: would use 3.50 GiB, " +
                "maximum: 3.50 GiB: MEMORY_LIMIT_EXCEEDED",
            ),
          )
          // retry batch (all 4 fit in one batch of 25)
          .mockResolvedValueOnce({
            json: () => Promise.resolve(summaryRows),
          })
          // evaluations
          .mockResolvedValueOnce({
            json: () => Promise.resolve([]),
          });

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        const result = await service.listAllTracesForProject(
          { ...baseInput, pageSize: 4 } as GetAllTracesForProjectInput,
          protections,
          { ownRead: OWN_READ },
        );

        expect(result).not.toBeNull();
        const traces = result!.groups.flat();
        expect(traces).toHaveLength(4);
      });

      it("splits into 25-ID batches when retrying with >25 traces", async () => {
        const traceIds = Array.from({ length: 30 }, (_, i) => `trace-${i}`);
        const summaryRows = traceIds.map((id, i) => ({
          ...makeSummaryRow(id),
          ts_OccurredAt: Date.now() - i * 1000,
        }));
        const idRows = traceIds.map((id) => ({ TraceId: id }));

        mockClickHouseQuery
          // count
          .mockResolvedValueOnce({
            json: () => Promise.resolve([{ total: String(traceIds.length) }]),
          })
          // IDs
          .mockResolvedValueOnce({
            json: () => Promise.resolve(idRows),
          })
          // summary — OOM
          .mockRejectedValueOnce(new Error("MEMORY_LIMIT_EXCEEDED"))
          // retry batch 1: traces 0-24
          .mockResolvedValueOnce({
            json: () => Promise.resolve(summaryRows.slice(0, 25)),
          })
          // retry batch 2: traces 25-29
          .mockResolvedValueOnce({
            json: () => Promise.resolve(summaryRows.slice(25)),
          })
          // evaluations
          .mockResolvedValueOnce({
            json: () => Promise.resolve([]),
          });

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        const result = await service.listAllTracesForProject(
          { ...baseInput, pageSize: 30 } as GetAllTracesForProjectInput,
          protections,
          { ownRead: OWN_READ },
        );

        expect(result).not.toBeNull();
        const traces = result!.groups.flat();
        expect(traces).toHaveLength(30);

        // Verify batch split: call 0=count, 1=IDs, 2=OOM, 3=batch1, 4=batch2
        const batch1Params = mockClickHouseQuery.mock.calls[3]![0];
        const batch2Params = mockClickHouseQuery.mock.calls[4]![0];
        expect(batch1Params.query_params.pageTraceIds).toHaveLength(25);
        expect(batch2Params.query_params.pageTraceIds).toHaveLength(5);
      });

      it("re-throws non-OOM errors from summary query", async () => {
        const idRows = [{ TraceId: "trace-1" }];

        mockClickHouseQuery
          .mockResolvedValueOnce({
            json: () => Promise.resolve([{ total: "1" }]),
          })
          .mockResolvedValueOnce({
            json: () => Promise.resolve(idRows),
          })
          .mockRejectedValueOnce(new Error("SYNTAX_ERROR: bad query"));

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        await expect(
          service.listAllTracesForProject(baseInput, protections, { ownRead: OWN_READ }),
        ).rejects.toThrow("SYNTAX_ERROR");
      });
    });

    describe("when ClickHouse MEMORY_LIMIT_EXCEEDED on evaluations query", () => {
      it("retries evaluations in batches and returns traces", async () => {
        const summaryRows = [makeSummaryRow("trace-1")];
        mockClickHouseQuery
          // count
          .mockResolvedValueOnce({
            json: () => Promise.resolve([{ total: "1" }]),
          })
          // IDs
          .mockResolvedValueOnce({
            json: () => Promise.resolve([{ TraceId: "trace-1" }]),
          })
          // summary
          .mockResolvedValueOnce({
            json: () => Promise.resolve(summaryRows),
          })
          // evaluations — OOM
          .mockRejectedValueOnce(
            Object.assign(new Error("Query memory limit exceeded"), {
              type: "MEMORY_LIMIT_EXCEEDED",
            }),
          )
          // evaluations retry batch
          .mockResolvedValueOnce({
            json: () => Promise.resolve([]),
          });

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        const result = await service.listAllTracesForProject(baseInput, protections, {
          ownRead: OWN_READ,
        });

        expect(result).not.toBeNull();
        expect(result!.groups.flat()).toHaveLength(1);
      });
    });

    describe("when includeSpans is true", () => {
      it("fetches and attaches spans to traces", async () => {
        const summaryRow = makeSummaryRow("trace-1");
        const spanRow = makeSpanRow("trace-1", "span-1");

        mockClickHouseQuery
          // 1st call: count query
          .mockResolvedValueOnce({
            json: () => Promise.resolve([{ total: "1" }]),
          })
          // 2nd call: IDs query
          .mockResolvedValueOnce({
            json: () => Promise.resolve([{ TraceId: "trace-1" }]),
          })
          // 3rd call: data query (fetchTracesWithPagination)
          .mockResolvedValueOnce({
            json: () => Promise.resolve([summaryRow]),
          })
          // 4th call: trace summary query (fetchTracesWithSpansJoined - summaries)
          .mockResolvedValueOnce({
            json: () => Promise.resolve([summaryRow]),
          })
          // 5th call: spans query (fetchTracesWithSpansJoined - spans)
          .mockResolvedValueOnce({
            json: () => Promise.resolve([spanRow]),
          })
          // 6th call: evaluation query
          .mockResolvedValueOnce({
            json: () => Promise.resolve([]),
          });

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        const result = await service.listAllTracesForProject(baseInput, protections, {
          includeSpans: true,
          ownRead: OWN_READ,
        });

        expect(result).not.toBeNull();
        const traces = result!.groups.flat();
        expect(traces).toHaveLength(1);
        expect(traces[0]!.spans).toHaveLength(1);
        expect(traces[0]!.spans[0]!.span_id).toBe("span-1");

        // The span read is the heavy one: uncapped, a trace with no usable
        // OccurredAt scans every partition and gets stopped by the server's
        // OvercommitTracker, which picks its victim cluster-wide — one bad
        // read degrades unrelated queries. Pinning the cap to this specific
        // call is the point; a cap merely present somewhere protects nothing.
        const spanQuery = mockClickHouseQuery.mock.calls[4]?.[0];
        expect(spanQuery.query).toContain("FROM stored_spans");
        expect(spanQuery.clickhouse_settings).toHaveProperty("max_memory_usage");
      });
    });
  });

  describe("getTracesWithSpans()", () => {
    describe("when the join read hits MEMORY_LIMIT_EXCEEDED", () => {
      it("retries in batches and returns all traces with their spans", async () => {
        const traceIds = ["trace-0", "trace-1"];

        mockClickHouseQuery
          // resolve: min/max OccurredAt for the ids (no occurredAt passed)
          .mockResolvedValueOnce({
            json: () => Promise.resolve([{ fromMs: 1_000_000, toMs: 2_000_000 }]),
          })
          // summary query for the full list — OOM
          .mockRejectedValueOnce(
            new Error(
              "Query memory limit exceeded: would use 3.50 GiB, " +
                "maximum: 3.50 GiB: MEMORY_LIMIT_EXCEEDED",
            ),
          )
          // retry batch (both traces fit in one batch of 25): summary then spans
          .mockResolvedValueOnce({
            json: () => Promise.resolve(traceIds.map((id) => makeSummaryRow(id))),
          })
          .mockResolvedValueOnce({
            json: () => Promise.resolve(traceIds.map((id) => makeSpanRow(id, `${id}-s`))),
          });

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        const traces = await service.findTracesWithSpans({
          authorization: OWN_READ,
          projectId: "proj_123",
          traceIds,
          protections,
        });

        expect(traces).not.toBeNull();
        expect(traces!.map((t) => t.trace_id).toSorted()).toEqual(traceIds);
        for (const trace of traces!) {
          expect(trace.spans).toHaveLength(1);
        }
      });

      it("splits into 25-trace batches when retrying with >25 traces", async () => {
        const traceIds = Array.from({ length: 30 }, (_, i) => `trace-${i}`);

        mockClickHouseQuery
          // resolve: min/max OccurredAt for the ids (no occurredAt passed)
          .mockResolvedValueOnce({
            json: () => Promise.resolve([{ fromMs: 1_000_000, toMs: 2_000_000 }]),
          })
          // full-list summary — OOM
          .mockRejectedValueOnce(new Error("MEMORY_LIMIT_EXCEEDED"))
          // batch 1: summary (0-24) then spans
          .mockResolvedValueOnce({
            json: () => Promise.resolve(traceIds.slice(0, 25).map((id) => makeSummaryRow(id))),
          })
          .mockResolvedValueOnce({
            json: () =>
              Promise.resolve(traceIds.slice(0, 25).map((id) => makeSpanRow(id, `${id}-s`))),
          })
          // batch 2: summary (25-29) then spans
          .mockResolvedValueOnce({
            json: () => Promise.resolve(traceIds.slice(25).map((id) => makeSummaryRow(id))),
          })
          .mockResolvedValueOnce({
            json: () => Promise.resolve(traceIds.slice(25).map((id) => makeSpanRow(id, `${id}-s`))),
          });

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        const traces = await service.findTracesWithSpans({
          authorization: OWN_READ,
          projectId: "proj_123",
          traceIds,
          protections,
        });

        expect(traces).toHaveLength(30);
        // call 0 = resolve, 1 = OOM full summary, 2 = summary batch1,
        // 3 = spans batch1, 4 = summary batch2, 5 = spans batch2
        const batch1Summary = mockClickHouseQuery.mock.calls[2]![0];
        const batch2Summary = mockClickHouseQuery.mock.calls[4]![0];
        expect(batch1Summary.query_params.traceIds).toHaveLength(25);
        expect(batch2Summary.query_params.traceIds).toHaveLength(5);
      });

      it("does not batch-retry non-OOM errors", async () => {
        mockClickHouseQuery.mockRejectedValue(new Error("SYNTAX_ERROR: bad query"));

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        await expect(
          service.findTracesWithSpans({
            authorization: OWN_READ,
            projectId: "proj_123",
            traceIds: ["trace-0"],
            protections,
          }),
        ).rejects.toThrow(/Failed to fetch traces with spans/i);
        // The resolve fails open (call 1), then the summary's non-OOM error
        // propagates without per-batch retries (call 2) — no retry loop.
        expect(mockClickHouseQuery).toHaveBeenCalledTimes(2);
      });
    });

    describe("when an occurredAt range is supplied", () => {
      const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000;

      it("bounds the summary read to the OccurredAt window (±2 days)", async () => {
        mockClickHouseQuery
          .mockResolvedValueOnce({
            json: () => Promise.resolve([makeSummaryRow("trace-0")]),
          })
          .mockResolvedValueOnce({
            json: () => Promise.resolve([makeSpanRow("trace-0", "trace-0-s")]),
          });

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        await service.findTracesWithSpans({
          authorization: OWN_READ,
          projectId: "proj_123",
          traceIds: ["trace-0"],
          protections,
          occurredAt: {
            from: 1_000_000,
            to: 2_000_000,
          },
        });

        const summaryCall = mockClickHouseQuery.mock.calls[0]![0];
        // Both bounds present in both the outer scan and the inner dedup
        // subquery (a dropped upper bound would leave the read half-open).
        expect(
          summaryCall.query.match(/OccurredAt >= fromUnixTimestamp64Milli/g) ?? [],
        ).toHaveLength(2);
        expect(
          summaryCall.query.match(/OccurredAt <= fromUnixTimestamp64Milli/g) ?? [],
        ).toHaveLength(2);
        expect(summaryCall.query_params.fromMs).toBe(1_000_000 - TWO_DAYS_MS);
        expect(summaryCall.query_params.toMs).toBe(2_000_000 + TWO_DAYS_MS);
      });
    });

    describe("when no occurredAt range is supplied", () => {
      it("resolves the OccurredAt window from a sort-key seek and bounds the summary read", async () => {
        const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000;
        mockClickHouseQuery
          // resolve: min/max OccurredAt for the trace ids (light sort-key seek)
          .mockResolvedValueOnce({
            json: () => Promise.resolve([{ fromMs: 1_000_000, toMs: 2_000_000 }]),
          })
          .mockResolvedValueOnce({
            json: () => Promise.resolve([makeSummaryRow("trace-0")]),
          })
          .mockResolvedValueOnce({
            json: () => Promise.resolve([makeSpanRow("trace-0", "trace-0-s")]),
          });

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        await service.findTracesWithSpans({
          authorization: OWN_READ,
          projectId: "proj_123",
          traceIds: ["trace-0"],
          protections,
        });

        const resolveCall = mockClickHouseQuery.mock.calls[0]![0];
        expect(resolveCall.query).toContain("min(OccurredAt)");
        expect(resolveCall.query).toContain("max(OccurredAt)");

        const summaryCall = mockClickHouseQuery.mock.calls[1]![0];
        // Bounded to the resolved window (±2 days) in outer scan and inner dedup.
        expect(
          summaryCall.query.match(/OccurredAt >= fromUnixTimestamp64Milli/g) ?? [],
        ).toHaveLength(2);
        expect(summaryCall.query_params.fromMs).toBe(1_000_000 - TWO_DAYS_MS);
        expect(summaryCall.query_params.toMs).toBe(2_000_000 + TWO_DAYS_MS);
      });

      /** @scenario "Traces the resolve finds no filed summary for read only the epoch partition" */
      it("bounds the summary read to the epoch partition when the ids resolve to no rows", async () => {
        mockClickHouseQuery
          // resolve finds nothing -> min/max default to epoch (0) = "no window"
          .mockResolvedValueOnce({
            json: () => Promise.resolve([{ fromMs: 0, toMs: 0 }]),
          })
          .mockResolvedValueOnce({
            json: () => Promise.resolve([makeSummaryRow("trace-0")]),
          })
          .mockResolvedValueOnce({
            json: () => Promise.resolve([makeSpanRow("trace-0", "trace-0-s")]),
          });

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        await service.findTracesWithSpans({
          authorization: OWN_READ,
          projectId: "proj_123",
          traceIds: ["trace-0"],
          protections,
        });

        const summaryCall = mockClickHouseQuery.mock.calls[1]![0];
        // Only the sentinel rows' epoch partition, in outer scan and inner dedup.
        expect(
          summaryCall.query.match(/OccurredAt >= fromUnixTimestamp64Milli/g) ?? [],
        ).toHaveLength(2);
        expect(summaryCall.query_params.fromMs).toBe(0);
        expect(summaryCall.query_params.toMs).toBe(0);
      });

      it("fails open to the unbounded read when the resolve query errors", async () => {
        mockClickHouseQuery
          // resolve errors (transient ClickHouse failure)
          .mockRejectedValueOnce(new Error("resolve boom"))
          .mockResolvedValueOnce({
            json: () => Promise.resolve([makeSummaryRow("trace-0")]),
          })
          .mockResolvedValueOnce({
            json: () => Promise.resolve([makeSpanRow("trace-0", "trace-0-s")]),
          });

        const service = mappedLegacyRead({
          resolveClickHouseClient: testResolveClickHouseClient,
          traceCanonicalisation,
        });

        const traces = await service.findTracesWithSpans({
          authorization: OWN_READ,
          projectId: "proj_123",
          traceIds: ["trace-0"],
          protections,
        });

        // The read still succeeds; the summary just stays unbounded (the
        // pre-optimization behaviour) rather than propagating the resolve error.
        expect(traces).toHaveLength(1);
        const summaryCall = mockClickHouseQuery.mock.calls[1]![0];
        expect(summaryCall.query).not.toContain("OccurredAt >=");
        expect(summaryCall.query_params.fromMs).toBeUndefined();
      });
    });
  });
});

describe("isClickHouseMemoryLimitError", () => {
  // Two handled errors the resilient ClickHouse client raises, named here rather than imported
  // (they're the ANALYTICS package's); predicate reads only code/reasons, not response body.
  class TranslatedClickHouseError extends HandledError {
    constructor(code: "query_memory_exceeded" | "clickhouse_unavailable", reasons: Error[]) {
      super(code as never, "The analytics store could not answer this query", {
        httpStatus: 503,
        fault: "platform",
        reasons,
      });
    }
  }

  it("recognizes the resilient client's translated query_memory_exceeded", async () => {
    const { TraceLegacyReadClickHouseRepository } =
      await import("../trace-legacy-read.repository.ts");

    const translated = new TranslatedClickHouseError("query_memory_exceeded", [
      new Error("some driver detail without the fragment"),
    ]);

    expect(TraceLegacyReadClickHouseRepository.isClickHouseMemoryLimitError(translated)).toBe(true);
  });

  it("recognizes a handled error wrapping a raw MEMORY_LIMIT_EXCEEDED in reasons", async () => {
    const { TraceLegacyReadClickHouseRepository } =
      await import("../trace-legacy-read.repository.ts");

    const wrapped = new TranslatedClickHouseError("clickhouse_unavailable", [
      new Error("Code: 241. DB::Exception: ... (MEMORY_LIMIT_EXCEEDED)"),
    ]);

    expect(TraceLegacyReadClickHouseRepository.isClickHouseMemoryLimitError(wrapped)).toBe(true);
  });

  it("does not match an unrelated handled error", async () => {
    const { TraceLegacyReadClickHouseRepository } =
      await import("../trace-legacy-read.repository.ts");

    const unrelated = new TranslatedClickHouseError("clickhouse_unavailable", [
      new Error("connection refused"),
    ]);

    expect(TraceLegacyReadClickHouseRepository.isClickHouseMemoryLimitError(unrelated)).toBe(false);
  });
});
