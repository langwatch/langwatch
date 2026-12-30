import { createApiFixture } from "@langwatch/test-harness/api-fixture";
/**
 * Claude Code content enrichment at read time: real enrichment adapter + join,
 * mocked trace read and log-record store (no Docker).
 * @vitest-environment node
 */
import type {
  Protections,
  Span,
  Trace,
  TraceCanonicalisationService,
} from "@langwatch/trace-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  TraceLogRecordBatchReader,
  TraceLogRecordReader,
} from "../../../claude-code/rules/claude-code-log-enrichment.rules.ts";

const {
  mockGetTracesWithSpans,
  mockGetTracesByThreadId,
  mockGetTracesWithSpansByThreadIds,
  mockGetAllTracesForProject,
} = vi.hoisted(() => ({
  mockGetTracesWithSpans: vi.fn(),
  mockGetTracesByThreadId: vi.fn(),
  mockGetTracesWithSpansByThreadIds: vi.fn(),
  mockGetAllTracesForProject: vi.fn(),
}));

vi.mock("langwatch", () => ({
  getLangWatchTracer: () => ({
    withActiveSpan: (_name: string, ...args: unknown[]) => {
      const fn = args.length === 1 ? args[0] : args[1];
      const fakeSpan = { setAttribute: () => {}, setAttributes: () => {} };
      return (fn as (s: typeof fakeSpan) => Promise<unknown>)(fakeSpan);
    },
  }),
}));

import { ownProof } from "../../../../__tests__/support/authorization-proofs.fixture.ts";
import type { TraceEditOverlayService } from "../../../edit-overlay/services/trace-edit-overlay.service.ts";
import type { TraceLegacyReadRepository } from "../../repositories/trace-legacy-read.repository.ts";
import type { LegacyTraceMappingService } from "../legacy-trace-mapping.service.ts";
import { TraceLegacyReadService } from "../trace-legacy-read.service.ts";

const PROJECT_ID = "project_test";
const OWN_READ = ownProof({ projectId: PROJECT_ID });
const TRACE_ID = "a3c6656cf433e97549f654034be02955";
const REQUEST_ID = "req_011CcuGBf1aBcDeFgHiJkLmN";
const REPL = "repl_main_thread";
/** What ingest computed from the span's own tokens, and what every read shows. */
const STORED_COST = 0.193022;

const protections: Protections = {
  canSeeCosts: true,
  canSeePiiData: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
} as Protections;

function claudeLlmSpan(over: Partial<Span> = {}): Span {
  return {
    span_id: "span-1",
    parent_id: null,
    trace_id: TRACE_ID,
    type: "llm",
    name: "claude_code.llm_request",
    input: null,
    output: null,
    error: null,
    timestamps: {
      started_at: 1_700_000_000_000,
      finished_at: 1_700_000_001_000,
    },
    metrics: { prompt_tokens: 120, completion_tokens: 8, cost: STORED_COST },
    params: { request_id: REQUEST_ID, query_source: REPL },
    model: "claude-opus-4-8[1m]",
    vendor: "anthropic",
    ...over,
  } as Span;
}

function makeTrace({ origin, spans }: { origin: string; spans: Span[] }): Trace {
  return {
    trace_id: TRACE_ID,
    project_id: PROJECT_ID,
    metadata: { "langwatch.origin": origin },
    timestamps: {
      started_at: 1_700_000_000_000,
      inserted_at: 1_700_000_000_000,
      updated_at: 1_700_000_001_000,
    },
    spans,
  } as Trace;
}

function logRow(
  attributes: Record<string, string>,
  timeUnixMs: number,
): NonNullable<Awaited<ReturnType<TraceLogRecordReader["getLogsByTraceId"]>>>[number] {
  return {
    traceId: TRACE_ID,
    spanId: "77bb432be48046f6",
    timeUnixMs,
    body: attributes["event.name"] ?? "",
    attributes,
    resourceAttributes: { "langwatch.origin": "coding_agent" },
    scopeName: "com.anthropic.claude_code.events",
    scopeVersion: null,
  } as NonNullable<Awaited<ReturnType<TraceLogRecordReader["getLogsByTraceId"]>>>[number];
}

const CLAUDE_LOG_ROWS = [
  logRow(
    {
      "event.name": "user_prompt",
      prompt: "summarise the repo",
      query_source: REPL,
    },
    100,
  ),
  logRow(
    {
      "event.name": "api_request",
      request_id: REQUEST_ID,
      query_source: REPL,
      cost_usd: "0.0421",
    },
    200,
  ),
  logRow(
    {
      "event.name": "assistant_response",
      request_id: REQUEST_ID,
      query_source: REPL,
      response: "Here is the summary.",
    },
    210,
  ),
];

/** Evaluation's shared runs, which this test does not read. */
function refusingEvaluations<T extends object>(): T {
  return new Proxy(
    {},
    {
      get: () => () => {
        throw new Error("this test reads no evaluation behind a trace");
      },
    },
  ) as T;
}

/** A batch reader answering each trace through the single-trace double, so both count reads. */
function batchOver(
  getLogsByTraceId: TraceLogRecordReader["getLogsByTraceId"],
): TraceLogRecordBatchReader["getLogsByTraceIds"] {
  return async ({ tenantId, traces }) =>
    new Map(
      await Promise.all(
        traces.map(
          async ({ traceId, occurredAtMs }) =>
            [traceId, await getLogsByTraceId({ tenantId, traceId, occurredAtMs })] as const,
        ),
      ),
    );
}

function makeService(
  getLogsByTraceId: TraceLogRecordReader["getLogsByTraceId"],
  getLogsByTraceIds: TraceLogRecordBatchReader["getLogsByTraceIds"] = batchOver(getLogsByTraceId),
): TraceLegacyReadService {
  return TraceLegacyReadService.create({
    traceCanonicalisation: {} as TraceCanonicalisationService,
    traceRead: createApiFixture<TraceLegacyReadRepository>(
      {
        findTraceSummaries: vi.fn(),
        resolveTraceIdByPrefix: vi.fn().mockResolvedValue([]),
        findCustomersAndLabels: vi.fn(),
        findDistinctFieldNames: vi.fn(),
        findTopicCounts: vi.fn(),
        findSpanForPromptStudio: vi.fn(),
      },
      "trace read store",
    ),
    mapping: createApiFixture<LegacyTraceMappingService>(
      {
        findTracesWithSpans: mockGetTracesWithSpans,
        findTracesByThreadId: mockGetTracesByThreadId,
        findTracesWithSpansByThreadIds: mockGetTracesWithSpansByThreadIds,
        listAllTracesForProject: mockGetAllTracesForProject,
      },
      "legacy trace mapping",
    ),
    editOverlay: {} as TraceEditOverlayService,
    logRecordStorage: { getLogsByTraceId, getLogsByTraceIds },
    // The enrichment join reads no evaluation; a refusing double proves it.
    evaluationRuns: refusingEvaluations(),
  });
}

describe("TraceService.findById — Claude Code log content enrichment", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("given a coding-agent-origin trace with a real llm_request span and its content logs", () => {
    it("joins capped input and output onto the span", async () => {
      mockGetTracesWithSpans.mockResolvedValue([
        makeTrace({ origin: "coding_agent", spans: [claudeLlmSpan()] }),
      ]);
      const getLogs = vi.fn().mockResolvedValue(CLAUDE_LOG_ROWS);
      const service = makeService(getLogs);

      const trace = await service.findById({
        authorization: OWN_READ,
        projectId: PROJECT_ID,
        traceId: TRACE_ID,
        protections,
      });
      const span = trace?.spans?.[0];

      expect(span?.input).toEqual({
        type: "text",
        value: "summarise the repo",
      });
      expect(span?.output).toEqual({
        type: "text",
        value: "Here is the summary.",
      });
      expect(span?.metrics?.cost).toBe(STORED_COST);
    });

    it("reads the trace's logs once, time-capped by the trace's start time", async () => {
      mockGetTracesWithSpans.mockResolvedValue([
        makeTrace({ origin: "coding_agent", spans: [claudeLlmSpan()] }),
      ]);
      const getLogs = vi.fn().mockResolvedValue(CLAUDE_LOG_ROWS);
      const service = makeService(getLogs);

      await service.findById({
        authorization: OWN_READ,
        projectId: PROJECT_ID,
        traceId: TRACE_ID,
        protections,
      });

      expect(getLogs).toHaveBeenCalledTimes(1);
      expect(getLogs).toHaveBeenCalledWith({
        tenantId: PROJECT_ID,
        traceId: TRACE_ID,
        occurredAtMs: 1_700_000_000_000,
      });
    });

    it("preserves the span's real token metrics and its stored cost", async () => {
      mockGetTracesWithSpans.mockResolvedValue([
        makeTrace({ origin: "coding_agent", spans: [claudeLlmSpan()] }),
      ]);
      const service = makeService(vi.fn().mockResolvedValue(CLAUDE_LOG_ROWS));

      const trace = await service.findById({
        authorization: OWN_READ,
        projectId: PROJECT_ID,
        traceId: TRACE_ID,
        protections,
      });

      expect(trace?.spans?.[0]?.metrics?.prompt_tokens).toBe(120);
      expect(trace?.spans?.[0]?.metrics?.completion_tokens).toBe(8);
      expect(trace?.spans?.[0]?.metrics?.cost).toBe(STORED_COST);
    });
  });

  describe("given a non-coding-agent trace", () => {
    it("does not read the logs and leaves the spans untouched", async () => {
      mockGetTracesWithSpans.mockResolvedValue([
        makeTrace({ origin: "application", spans: [claudeLlmSpan()] }),
      ]);
      const getLogs = vi.fn().mockResolvedValue(CLAUDE_LOG_ROWS);
      const service = makeService(getLogs);

      const trace = await service.findById({
        authorization: OWN_READ,
        projectId: PROJECT_ID,
        traceId: TRACE_ID,
        protections,
      });

      expect(getLogs).not.toHaveBeenCalled();
      expect(trace?.spans?.[0]?.input ?? null).toBeNull();
      expect(trace?.spans?.[0]?.output ?? null).toBeNull();
    });
  });

  describe("given a coding-agent trace with no content logs", () => {
    it("no-ops, returning the spans unchanged", async () => {
      mockGetTracesWithSpans.mockResolvedValue([
        makeTrace({ origin: "coding_agent", spans: [claudeLlmSpan()] }),
      ]);
      const service = makeService(vi.fn().mockResolvedValue([]));

      const trace = await service.findById({
        authorization: OWN_READ,
        projectId: PROJECT_ID,
        traceId: TRACE_ID,
        protections,
      });

      expect(trace?.spans?.[0]?.input ?? null).toBeNull();
      expect(trace?.spans?.[0]?.metrics?.cost).toBe(STORED_COST);
    });
  });

  describe("given the log read fails", () => {
    it("degrades to the un-enriched trace instead of throwing", async () => {
      mockGetTracesWithSpans.mockResolvedValue([
        makeTrace({ origin: "coding_agent", spans: [claudeLlmSpan()] }),
      ]);
      const service = makeService(vi.fn().mockRejectedValue(new Error("clickhouse down")));

      const trace = await service.findById({
        authorization: OWN_READ,
        projectId: PROJECT_ID,
        traceId: TRACE_ID,
        protections,
      });

      expect(trace?.spans?.[0]?.input ?? null).toBeNull();
    });
  });
});

/** Enrichment on multi-trace reads (evals, export, threads) must match
 * findById behavior. */
describe("TraceService — multi-trace read enrichment", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const enrichedInput = { type: "text", value: "summarise the repo" };
  const enrichedOutput = { type: "text", value: "Here is the summary." };

  describe("when reading via getTracesWithSpans", () => {
    it("enriches a coding-agent trace with input and output", async () => {
      mockGetTracesWithSpans.mockResolvedValue([
        makeTrace({ origin: "coding_agent", spans: [claudeLlmSpan()] }),
      ]);
      const getLogs = vi.fn().mockResolvedValue(CLAUDE_LOG_ROWS);
      const service = makeService(getLogs);

      const traces = await service.getTracesWithSpans({
        authorization: OWN_READ,
        projectId: PROJECT_ID,
        traceIds: [TRACE_ID],
        protections,
      });

      expect(traces[0]?.spans?.[0]?.input).toEqual(enrichedInput);
      expect(traces[0]?.spans?.[0]?.output).toEqual(enrichedOutput);
      expect(traces[0]?.spans?.[0]?.metrics?.cost).toBe(STORED_COST);
      expect(getLogs).toHaveBeenCalledTimes(1);
    });

    it("does not read logs for a non-coding-agent trace", async () => {
      mockGetTracesWithSpans.mockResolvedValue([
        makeTrace({ origin: "application", spans: [claudeLlmSpan()] }),
      ]);
      const getLogs = vi.fn().mockResolvedValue(CLAUDE_LOG_ROWS);
      const service = makeService(getLogs);

      const traces = await service.getTracesWithSpans({
        authorization: OWN_READ,
        projectId: PROJECT_ID,
        traceIds: [TRACE_ID],
        protections,
      });

      expect(getLogs).not.toHaveBeenCalled();
      expect(traces[0]?.spans?.[0]?.input ?? null).toBeNull();
    });
  });

  describe("when a thread read answers 95 coding-agent traces", () => {
    /** @scenario "A page of coding-agent traces reads its logs a batch at a time" */
    it("reads their logs in 10 batched reads, one at a time, and none trace by trace", async () => {
      const traceIds = Array.from({ length: 95 }, (_, index) =>
        index.toString(16).padStart(32, "0"),
      );
      mockGetTracesWithSpansByThreadIds.mockResolvedValue(
        traceIds.map((traceId) => ({
          ...makeTrace({ origin: "coding_agent", spans: [claudeLlmSpan({ trace_id: traceId })] }),
          trace_id: traceId,
        })),
      );
      const getLogs = vi.fn().mockResolvedValue([]);
      let inFlight = 0;
      let peakInFlight = 0;
      const batchSizes: number[] = [];
      const getLogsBatch = vi.fn<TraceLogRecordBatchReader["getLogsByTraceIds"]>(
        async ({ traces }) => {
          inFlight += 1;
          peakInFlight = Math.max(peakInFlight, inFlight);
          batchSizes.push(traces.length);
          await new Promise((resolve) => setTimeout(resolve, 1));
          inFlight -= 1;
          return new Map(traces.map(({ traceId }) => [traceId, CLAUDE_LOG_ROWS]));
        },
      );
      const service = makeService(getLogs, getLogsBatch);

      const traces = await service.getTracesWithSpansByThreadIds({
        authorization: OWN_READ,
        projectId: PROJECT_ID,
        threadIds: ["thread-1"],
        protections,
      });

      expect(getLogsBatch).toHaveBeenCalledTimes(10);
      expect(batchSizes).toEqual([10, 10, 10, 10, 10, 10, 10, 10, 10, 5]);
      expect(peakInFlight).toBe(1);
      expect(getLogs).not.toHaveBeenCalled();
      expect(traces).toHaveLength(95);
      expect(traces.every((trace) => trace.spans?.[0]?.input !== null)).toBe(true);
    });
  });

  describe("when reading via getTracesByThreadId", () => {
    it("enriches a coding-agent trace returned for the thread", async () => {
      mockGetTracesByThreadId.mockResolvedValue([
        makeTrace({ origin: "coding_agent", spans: [claudeLlmSpan()] }),
      ]);
      const getLogs = vi.fn().mockResolvedValue(CLAUDE_LOG_ROWS);
      const service = makeService(getLogs);

      const traces = await service.getTracesByThreadId({
        authorization: OWN_READ,
        projectId: PROJECT_ID,
        threadId: "thread-1",
        protections,
      });

      expect(traces[0]?.spans?.[0]?.input).toEqual(enrichedInput);
      expect(traces[0]?.spans?.[0]?.metrics?.cost).toBe(STORED_COST);
    });

    it("does not read logs for a non-coding-agent trace", async () => {
      mockGetTracesByThreadId.mockResolvedValue([
        makeTrace({ origin: "application", spans: [claudeLlmSpan()] }),
      ]);
      const getLogs = vi.fn().mockResolvedValue(CLAUDE_LOG_ROWS);
      const service = makeService(getLogs);

      await service.getTracesByThreadId({
        authorization: OWN_READ,
        projectId: PROJECT_ID,
        threadId: "thread-1",
        protections,
      });

      expect(getLogs).not.toHaveBeenCalled();
    });
  });

  describe("when reading via getAllTracesForProject with includeSpans", () => {
    const searchInput = {
      projectId: PROJECT_ID,
      startDate: 1_700_000_000_000,
      endDate: 1_700_000_002_000,
      filters: {},
    };

    /** @scenario search with includeSpans returns coding-agent spans enriched from log records */
    it("enriches coding-agent traces across the page's groups", async () => {
      mockGetAllTracesForProject.mockResolvedValue({
        groups: [
          [makeTrace({ origin: "coding_agent", spans: [claudeLlmSpan()] })],
          [
            {
              ...makeTrace({ origin: "application", spans: [claudeLlmSpan()] }),
              trace_id: "b".repeat(32),
            },
          ],
        ],
        totalHits: 2,
        traceChecks: {},
      });
      const getLogs = vi.fn().mockResolvedValue(CLAUDE_LOG_ROWS);
      const service = makeService(getLogs);

      const result = await service.getAllTracesForProject(searchInput as never, protections, {
        includeSpans: true,
        ownRead: OWN_READ,
      });

      expect(result.groups[0]?.[0]?.spans?.[0]?.input).toEqual(enrichedInput);
      expect(result.groups[0]?.[0]?.spans?.[0]?.metrics?.cost).toBe(STORED_COST);
      expect(result.groups[1]?.[0]?.spans?.[0]?.input ?? null).toBeNull();
      expect(getLogs).toHaveBeenCalledTimes(1);
    });

    /** @scenario search without includeSpans keeps the legacy empty spans shape */
    it("does not enrich or read logs when includeSpans is not set", async () => {
      const page = {
        groups: [[makeTrace({ origin: "coding_agent", spans: [] as Span[] })]],
        totalHits: 1,
        traceChecks: {},
      };
      mockGetAllTracesForProject.mockResolvedValue(page);
      const getLogs = vi.fn().mockResolvedValue(CLAUDE_LOG_ROWS);
      const service = makeService(getLogs);

      const result = await service.getAllTracesForProject(searchInput as never, protections, {
        ownRead: OWN_READ,
      });

      expect(getLogs).not.toHaveBeenCalled();
      expect(result).toBe(page);
    });

    it("returns the page untouched when no trace is coding-agent origin", async () => {
      const page = {
        groups: [[makeTrace({ origin: "application", spans: [claudeLlmSpan()] })]],
        totalHits: 1,
        traceChecks: {},
      };
      mockGetAllTracesForProject.mockResolvedValue(page);
      const getLogs = vi.fn().mockResolvedValue(CLAUDE_LOG_ROWS);
      const service = makeService(getLogs);

      const result = await service.getAllTracesForProject(searchInput as never, protections, {
        includeSpans: true,
        ownRead: OWN_READ,
      });

      expect(getLogs).not.toHaveBeenCalled();
      expect(result).toBe(page);
    });
  });

  describe("when reading via getTracesWithSpansByThreadIds", () => {
    it("enriches each coding-agent trace, reading logs per trace", async () => {
      mockGetTracesWithSpansByThreadIds.mockResolvedValue([
        makeTrace({ origin: "coding_agent", spans: [claudeLlmSpan()] }),
        makeTrace({ origin: "application", spans: [claudeLlmSpan()] }),
      ]);
      const getLogs = vi.fn().mockResolvedValue(CLAUDE_LOG_ROWS);
      const service = makeService(getLogs);

      const traces = await service.getTracesWithSpansByThreadIds({
        authorization: OWN_READ,
        projectId: PROJECT_ID,
        threadIds: ["thread-1"],
        protections,
      });

      // Only the coding-agent trace is enriched; only its log read happens.
      expect(traces[0]?.spans?.[0]?.input).toEqual(enrichedInput);
      expect(traces[1]?.spans?.[0]?.input ?? null).toBeNull();
      expect(getLogs).toHaveBeenCalledTimes(1);
    });

    it("holds the joined content to the reader's protections", async () => {
      mockGetTracesWithSpansByThreadIds.mockResolvedValue([
        makeTrace({ origin: "coding_agent", spans: [claudeLlmSpan()] }),
      ]);
      const service = makeService(vi.fn().mockResolvedValue(CLAUDE_LOG_ROWS));

      const traces = await service.getTracesWithSpansByThreadIds({
        authorization: OWN_READ,
        projectId: PROJECT_ID,
        threadIds: ["thread-1"],
        protections: { ...protections, canSeeCapturedInput: false, canSeeCapturedOutput: false },
      });

      expect(JSON.stringify(traces)).not.toContain("summarise the repo");
      expect(JSON.stringify(traces)).not.toContain("Here is the summary.");
      expect(traces[0]?.spans?.[0]?.output).toEqual({ type: "text", value: "[REDACTED]" });
    });

    /** @scenario "Tool calls the key may not see stay out of the conversation" */
    it("hides a joined tool result and keeps the prompt when tool calls are hidden", async () => {
      mockGetTracesWithSpansByThreadIds.mockResolvedValue([
        makeTrace({ origin: "coding_agent", spans: [claudeLlmSpan()] }),
      ]);
      const toolResult = JSON.stringify([
        { role: "tool", tool_call_id: "call_1", content: "balance 4200" },
      ]);
      const rows = CLAUDE_LOG_ROWS.map((row) =>
        row.attributes["event.name"] === "assistant_response"
          ? { ...row, attributes: { ...row.attributes, response: toolResult } }
          : row,
      );
      const service = makeService(vi.fn().mockResolvedValue(rows));
      const read = (canSee: boolean) =>
        service.getTracesWithSpansByThreadIds({
          authorization: OWN_READ,
          projectId: PROJECT_ID,
          threadIds: ["thread-1"],
          protections: {
            ...protections,
            contentCategories: {
              input: { canSee: true, restrictVisibleTo: null },
              output: { canSee: true, restrictVisibleTo: null },
              system: { canSee: true, restrictVisibleTo: null },
              tools: { canSee, restrictVisibleTo: null },
            },
          },
        });

      const hidden = JSON.stringify(await read(false));
      expect(hidden).toContain("summarise the repo");
      expect(hidden).not.toContain("balance 4200");
      expect(JSON.stringify(await read(true))).toContain("balance 4200");
    });

    it("does not read logs when no trace is coding-agent origin", async () => {
      mockGetTracesWithSpansByThreadIds.mockResolvedValue([
        makeTrace({ origin: "application", spans: [claudeLlmSpan()] }),
      ]);
      const getLogs = vi.fn().mockResolvedValue(CLAUDE_LOG_ROWS);
      const service = makeService(getLogs);

      await service.getTracesWithSpansByThreadIds({
        authorization: OWN_READ,
        projectId: PROJECT_ID,
        threadIds: ["thread-1"],
        protections,
      });

      expect(getLogs).not.toHaveBeenCalled();
    });
  });
});

describe("TraceService.findById — log content joined after protections", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("given a viewer who may not see captured input or tool calls", () => {
    /** @scenario "Content joined from coding-agent logs passes the same protections" */
    it("redacts the joined input instead of returning it as captured", async () => {
      mockGetTracesWithSpans.mockResolvedValue([
        makeTrace({ origin: "coding_agent", spans: [claudeLlmSpan()] }),
      ]);
      const service = makeService(vi.fn().mockResolvedValue(CLAUDE_LOG_ROWS));
      const hidden = { canSee: false, restrictVisibleTo: "Admins" };
      const visible = { canSee: true, restrictVisibleTo: null };

      const trace = await service.findById({
        authorization: OWN_READ,
        projectId: PROJECT_ID,
        traceId: TRACE_ID,
        protections: {
          ...protections,
          canSeeCapturedInput: false,
          contentCategories: { input: hidden, output: visible, system: visible, tools: hidden },
        } as Protections,
      });

      expect(JSON.stringify(trace?.spans?.[0]?.input)).not.toContain("summarise the repo");
      expect(trace?.spans?.[0]?.output).toEqual({ type: "text", value: "Here is the summary." });
    });
  });
});
