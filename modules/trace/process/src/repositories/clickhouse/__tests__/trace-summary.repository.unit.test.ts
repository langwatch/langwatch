import { AuthorizedClickHouse } from "@langwatch/clickhouse-client";
import {
  idIndexedClientDouble,
  type ScriptedStatements,
} from "@langwatch/clickhouse-client/testing";
import { parse } from "@langwatch/ksuid";
import {
  clickHouseClientDouble,
  clickHouseQueryClientDouble,
} from "@langwatch/test-harness/client-doubles/clickhouse";
// Unit tests for `findByTraceId` OccurredAt-resolution branch selection.
// Three paths: no row -> null; positive ms -> partition-pruned; 0 -> legacy fallback
import type { TraceSummaryData } from "@langwatch/trace-contract";
import {
  MAX_PROCESSED_SPANS,
  TRACE_NAME_CHANGED_EVENT_TYPE,
  TRACE_NAME_CHANGED_EVENT_VERSION_LATEST,
  TRACE_NAME_FALLBACK_ATTRIBUTE,
  TRACE_SUMMARY_PROJECTION_VERSION_LATEST,
  TRACE_SUMMARY_PROJECTION_VERSION_PRE_STORAGE_ANCHOR,
} from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { ownProof } from "../../../__tests__/support/authorization-proofs.fixture.ts";
import { createFoldState } from "../../../eventing/__tests__/trace-subscriber.fixtures.ts";
import {
  createSpanReceivedEvent,
  createTestRuntime,
} from "../../../eventing/__tests__/trace-summary-test.fixtures.ts";
import { TraceSummaryFoldProjection } from "../../../eventing/trace-summary.projection.ts";
import { TraceCanonicalisationService } from "../../../features/derivation/services/trace-canonicalisation.service.ts";
import { TRACE_ID_INDEXES } from "../clickhouse.trace-id-indexes.database.ts";
import { TraceSummaryClickHouseRepository } from "../trace-summary.repository.ts";

const authorization = ownProof({ projectId: "tenant-1" });

/** A whole `findByTraceId` row, as ClickHouse's JSON writes it (64-bit integers as strings). */
const heavyRow = {
  ProjectionId: "p1",
  TenantId: "tenant-1",
  TraceId: "t1",
  Version: "v1",
  Attributes: {},
  OccurredAtMs: "0",
  EarliestSpanStartMs: "0",
  CreatedAt: "0",
  UpdatedAtMs: "0",
  ComputedIOSchemaVersion: "v1",
  ComputedInput: "log-input",
  ComputedOutput: "log-output",
  TimeToFirstTokenMs: null,
  TimeToLastTokenMs: null,
  TotalDurationMs: "0",
  TokensPerSecond: null,
  SpanCount: 0,
  ContainsErrorStatus: false,
  ContainsOKStatus: false,
  ErrorMessage: null,
  Models: [],
  TotalCost: null,
  NonBilledCost: null,
  UnpricedSpanCount: 0,
  UnpricedModels: [],
  TokensEstimated: false,
  TotalPromptTokenCount: null,
  TotalCompletionTokenCount: null,
  OutputFromRootSpan: false,
  OutputSpanEndTimeMs: "0",
  BlockedByGuardrail: false,
  RootSpanType: null,
  ContainsAi: false,
  ContainsPrompt: false,
  SelectedPromptId: null,
  SelectedPromptSpanId: null,
  LastUsedPromptId: null,
  LastUsedPromptVersionNumber: null,
  LastUsedPromptVersionId: null,
  LastUsedPromptSpanId: null,
  TopicId: null,
  SubTopicId: null,
  AnnotationIds: [],
  HasAnnotation: null,
  TraceName: "",
};

function makeRepo(responder: (sql: string) => unknown[]) {
  const queries: string[] = [];
  const parameters: Record<string, unknown>[] = [];
  const resolvedFor: (string | undefined)[] = [];
  const boundTenants: string[] = [];
  const declaredFullScans: string[] = [];
  const client = idIndexedClientDouble({
    indexes: TRACE_ID_INDEXES,
    driver: {
      execute: vi.fn<ScriptedStatements["execute"]>(
        async ({ sql, params, tenantId, SKIP_COLD_SCAN_CHECK }) => {
          queries.push(sql);
          if (SKIP_COLD_SCAN_CHECK === true) declaredFullScans.push(sql);
          parameters.push(params ?? {});
          boundTenants.push(tenantId);
          return { rows: responder(sql) };
        },
      ),
    },
  });
  return {
    repo: TraceSummaryClickHouseRepository.create({
      resolveClient: async () => clickHouseClientDouble(),
      clickhouse: new AuthorizedClickHouse({
        resolveClient: async (tenantId?: string) => {
          resolvedFor.push(tenantId);
          return client;
        },
      }),
    }),
    boundTenants,
    declaredFullScans,
    queries,
    parameters,
    resolvedFor,
  };
}

const isResolve = (sql: string) => sql.includes("count() AS rowCount");

describe("TraceSummaryClickHouseRepository.findByTraceId (tenancy)", () => {
  describe("given a tenant and a trace", () => {
    it("picks the tenant's own ClickHouse client", () => {
      // The tenant chooses which cluster is read, so a mix-up here is not a
      // filter that misses — it is a read of somebody else's storage.
      const { repo, resolvedFor } = makeRepo((sql) =>
        isResolve(sql) ? [{ rowCount: "1", occurredAtMs: "0" }] : [heavyRow],
      );

      return repo
        .findByTraceId({ authorization, traceId: "t1" })
        .then(() => expect(resolvedFor).toContain("tenant-1"));
    });

    it("binds the tenant, not the trace, as the tenant parameter", async () => {
      const { repo, parameters, boundTenants } = makeRepo((sql) =>
        isResolve(sql) ? [{ rowCount: "1", occurredAtMs: "0" }] : [heavyRow],
      );

      await repo.findByTraceId({ authorization, traceId: "t1" });

      expect(parameters.length).toBeGreaterThan(0);
      expect(boundTenants.every((tenantId) => tenantId === "tenant-1")).toBe(true);
      expect(parameters.every((params) => params.traceId === "t1")).toBe(true);
    });
  });
});

describe("TraceSummaryClickHouseRepository.findByTraceId (unit)", () => {
  it("issues an unbounded heavy read for the OccurredAt=0 sentinel", async () => {
    const { repo, queries } = makeRepo((sql) =>
      isResolve(sql) ? [{ rowCount: "1", occurredAtMs: "0" }] : [heavyRow],
    );

    const result = await repo.findByTraceId({ authorization, traceId: "t1" });

    expect(result).not.toBeNull();
    expect(result?.traceId).toBe("t1");
    const heavy = queries.find((q) => q.includes("ComputedInput"));
    expect(heavy).toBeDefined();
    expect(heavy!).not.toContain("OccurredAt >=");
  });

  it("issues a bounded heavy read when the resolve returns a positive OccurredAt", async () => {
    const { repo, queries } = makeRepo((sql) =>
      isResolve(sql) ? [{ rowCount: "1", occurredAtMs: String(Date.now()) }] : [heavyRow],
    );

    const result = await repo.findByTraceId({ authorization, traceId: "t1" });

    expect(result?.traceId).toBe("t1");
    const heavy = queries.find((q) => q.includes("ComputedInput"));
    expect(heavy).toBeDefined();
    expect(heavy!).toContain("OccurredAt >=");
  });

  it("declares the timeless resolve a full scan and no windowed read", async () => {
    const { repo, queries, declaredFullScans } = makeRepo((sql) =>
      isResolve(sql) ? [{ rowCount: "1", occurredAtMs: String(Date.now()) }] : [heavyRow],
    );

    await repo.findByTraceId({ authorization, traceId: "t1" });
    await repo.findByTraceId({
      authorization,
      traceId: "t1",
      window: { fromMs: 1_000, toMs: 2_000 },
    });

    expect(declaredFullScans).toHaveLength(1);
    expect(isResolve(declaredFullScans[0]!)).toBe(true);
    expect(
      queries
        .filter((q) => q.includes("ComputedInput"))
        .every((q) => !declaredFullScans.includes(q)),
    ).toBe(true);
  });

  it("skips the heavy read and returns null when the resolve finds no row", async () => {
    const { repo, queries } = makeRepo((sql) =>
      isResolve(sql) ? [{ rowCount: "0", occurredAtMs: null }] : [heavyRow],
    );

    const result = await repo.findByTraceId({
      authorization,
      traceId: "missing",
    });

    expect(result).toBeNull();
    expect(queries.some((q) => q.includes("ComputedInput"))).toBe(false);
  });

  it("applies an explicit window verbatim as one bounded read", async () => {
    const { repo, queries } = makeRepo(() => [heavyRow]);

    const result = await repo.findByTraceId({
      authorization,
      traceId: "t1",
      window: { fromMs: 1_000, toMs: 2_000 },
    });

    expect(result?.traceId).toBe("t1");
    expect(queries).toHaveLength(1);
    expect(queries[0]!).toContain("OccurredAt >=");
  });

  it("returns null on an explicit-window miss without a recovery ladder of its own", async () => {
    // The window caller (the fold executor) owns the unwindowed retry — a
    // second recovery here would re-run the resolve seek on a result the
    // executor is about to re-read anyway.
    const { repo, queries } = makeRepo(() => []);

    const result = await repo.findByTraceId({
      authorization,
      traceId: "t1",
      window: { fromMs: 1_000, toMs: 2_000 },
    });

    expect(result).toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries.some((q) => isResolve(q))).toBe(false);
  });
});

// Storage-anchor split (ADR-087): OccurredAt = partition/TTL, EarliestSpanStartMs = baseline
// Version-gated decode handles pre/post-split row ambiguity
describe("given the trace-summary row carries a storage anchor", () => {
  const anchorMs = 1_760_000_060_000;
  const baselineMs = 1_760_000_055_000;

  describe("when the row was written before filing time was held separately", () => {
    /** @scenario "A summary written before the change reports the same start it always did" */
    it("adopts its one OccurredAt as both the anchor and the timing baseline", async () => {
      const { repo } = makeRepo(() => [
        {
          ...heavyRow,
          Version: TRACE_SUMMARY_PROJECTION_VERSION_PRE_STORAGE_ANCHOR,
          OccurredAtMs: baselineMs,
          // The column did not exist when this row was written, so ClickHouse
          // reads it back as its DEFAULT 0. Decoding that as the baseline would
          // reset the trace's duration to start from its next span.
          EarliestSpanStartMs: 0,
        },
      ]);

      const result = await repo.findByTraceId({
        authorization,
        traceId: "t1",
        window: { fromMs: baselineMs - 1_000, toMs: baselineMs + 1_000 },
      });

      expect(result?.occurredAt).toBe(baselineMs);
      expect(result?.storageAnchorMs).toBe(baselineMs);
    });
  });

  describe("when the row was written after filing time was held separately", () => {
    /** @scenario "A summary written after the change reports its spans' start, not its filing time" */
    it("reads the baseline from its own column and never from the anchor", async () => {
      const { repo } = makeRepo(() => [
        {
          ...heavyRow,
          Version: TRACE_SUMMARY_PROJECTION_VERSION_LATEST,
          OccurredAtMs: anchorMs,
          EarliestSpanStartMs: baselineMs,
        },
      ]);

      const result = await repo.findByTraceId({
        authorization,
        traceId: "t1",
        window: { fromMs: anchorMs - 1_000, toMs: anchorMs + 1_000 },
      });

      expect(result?.occurredAt).toBe(baselineMs);
      expect(result?.storageAnchorMs).toBe(anchorMs);
    });

    /** @scenario "A summary written after the change reports its spans' start, not its filing time" */
    it("keeps reading the baseline from its own column after a later version bump", async () => {
      const { repo } = makeRepo(() => [
        {
          ...heavyRow,
          // A stamp this branch does not know about, standing in for the next
          // ordinary schema bump. It is still post-split, so the anchor must not
          // be handed back as the trace's start.
          Version: "2027-03-01",
          OccurredAtMs: anchorMs,
          EarliestSpanStartMs: baselineMs,
        },
      ]);

      const result = await repo.findByTraceId({
        authorization,
        traceId: "t1",
        window: { fromMs: anchorMs - 1_000, toMs: anchorMs + 1_000 },
      });

      expect(result?.occurredAt).toBe(baselineMs);
      expect(result?.storageAnchorMs).toBe(anchorMs);
    });
  });

  describe("when a state is written back", () => {
    function makeInsertRepo() {
      const insert = vi.fn().mockResolvedValue(undefined);
      const client = clickHouseClientDouble({ insert });
      return {
        repo: TraceSummaryClickHouseRepository.create({
          resolveClient: async () => client,
          clickhouse: new AuthorizedClickHouse({
            resolveClient: async () => clickHouseQueryClientDouble(),
          }),
        }),
        insert,
      };
    }

    const stateWith = (over: Partial<TraceSummaryData>): TraceSummaryData =>
      createFoldState({
        traceId: "t1",
        attributes: {},
        annotationIds: [],
        models: [],
        createdAt: anchorMs,
        updatedAt: anchorMs,
        LastEventOccurredAt: anchorMs,
        ...over,
      });

    it("puts the frozen anchor in OccurredAt and the baseline in its own column", async () => {
      const { repo, insert } = makeInsertRepo();

      await repo.upsert(
        stateWith({ storageAnchorMs: anchorMs, occurredAt: baselineMs }),
        "tenant-1",
        30,
      );

      const record = insert.mock.calls[0]?.[0]?.values[0];
      expect(record.OccurredAt).toEqual(new Date(anchorMs));
      expect(record.EarliestSpanStartMs).toBe(baselineMs);
    });

    it("never writes the epoch into the partition column, even with nothing to anchor on", async () => {
      const { repo, insert } = makeInsertRepo();
      const before = Date.now();

      // A state nothing could anchor: no frozen anchor, no span baseline, and a
      // createdAt that failed to parse (parseClickHouseDateTimeMs returns 0).
      await repo.upsert(
        stateWith({ storageAnchorMs: 0, occurredAt: 0, createdAt: 0 }),
        "tenant-1",
        30,
      );

      const record = insert.mock.calls[0]?.[0]?.values[0];
      expect(record.OccurredAt.getTime()).toBeGreaterThanOrEqual(before);
    });

    it("re-anchors a committed row whose anchor sits implausibly far ahead", async () => {
      const { repo, insert } = makeInsertRepo();
      const farFutureMs = Date.now() + 365 * 24 * 60 * 60 * 1000;

      await repo.upsert(stateWith({ storageAnchorMs: farFutureMs, occurredAt: 0 }), "tenant-1", 30);

      // Deliberate: such a row was filed in a future partition with a TTL
      // deadline to match and would have outlived its tenant's retention. The
      // chain then takes the next validated candidate, the state's own
      // createdAt, rather than jumping straight to fold time.
      const record = insert.mock.calls[0]?.[0]?.values[0];
      expect(record.OccurredAt).toEqual(new Date(anchorMs));
    });
  });
});

describe("given the trace-summary id layout (#9575)", () => {
  function makeWriteRepo(heavy: Record<string, unknown>) {
    const insert = vi.fn().mockResolvedValue(undefined);
    const { repo } = makeRepo((sql) => (isResolve(sql) ? [] : [heavy]));
    const writer = TraceSummaryClickHouseRepository.create({
      resolveClient: async () => clickHouseClientDouble({ insert }),
      clickhouse: new AuthorizedClickHouse({
        resolveClient: async () => clickHouseQueryClientDouble(),
      }),
    });
    const written = () => insert.mock.calls.map((call) => call[0]?.values[0]);
    return { repo, writer, written };
  }

  describe("when the stored row carries no IdLayout", () => {
    /**
     * @scenario "A trace summary stored before its id layout was recorded keeps its id on the next write"
     */
    it("reads it back as v1-legacy and writes the same legacy id again", async () => {
      const { repo, writer, written } = makeWriteRepo({ ...heavyRow, IdLayout: null });

      const stored = await repo.findByTraceId({
        authorization,
        traceId: "t1",
        window: { fromMs: 0, toMs: 2_000_000_000_000 },
      });
      const { tenantId: _tenantId, ...state } = stored!;
      await writer.upsert({ ...state, occurredAt: 1_760_000_000_000 }, "tenant-1", 30);
      const { idLayout: _idLayout, ...beforeTheColumn } = state;
      await writer.upsert({ ...beforeTheColumn, occurredAt: 1_760_000_000_000 }, "tenant-1", 30);

      const [rewritten, legacy] = written();
      expect(stored?.idLayout).toBe("v1-legacy");
      expect(rewritten.IdLayout).toBe("v1-legacy");
      expect(parse(rewritten.ProjectionId).layout).toBe("v1-legacy");
      expect(rewritten.ProjectionId).toBe(legacy.ProjectionId);
    });
  });

  describe("when the stored row records IdLayout v2", () => {
    it("reads it back as v2", async () => {
      const { repo } = makeWriteRepo({ ...heavyRow, IdLayout: "v2" });

      const stored = await repo.findByTraceId({
        authorization,
        traceId: "t1",
        window: { fromMs: 0, toMs: 2_000_000_000_000 },
      });

      expect(stored?.idLayout).toBe("v2");
    });
  });

  describe("when a trace was never stored", () => {
    /** @scenario "A new trace summary mints a corrected id and records its layout" */
    it("folds its first span from init and writes a v2 id", async () => {
      const { writer, written } = makeWriteRepo(heavyRow);
      const projection = TraceSummaryFoldProjection.create({
        store: { get: async () => ({ kind: "empty" }), store: async () => {} },
        traceCanonicalisation: TraceCanonicalisationService.create(),
        runtime: createTestRuntime(),
      });

      const state = projection.apply(projection.init(), createSpanReceivedEvent());
      await writer.upsert(state, "tenant-1", 30);

      const [record] = written();
      expect(state.idLayout).toBe("v2");
      expect(record.IdLayout).toBe("v2");
      expect(parse(record.ProjectionId).layout).toBe("v2");
    });
  });
});

describe("given when a trace's first span arrived", () => {
  const ARRIVED = 1_760_000_000_000;
  const WINDOW = { fromMs: 0, toMs: 2_000_000_000_000 };

  function harness(heavy: Record<string, unknown> = heavyRow) {
    const insert = vi.fn().mockResolvedValue(undefined);
    const { repo } = makeRepo((sql) => (isResolve(sql) ? [] : [heavy]));
    const writer = TraceSummaryClickHouseRepository.create({
      resolveClient: async () => clickHouseClientDouble({ insert }),
      clickhouse: new AuthorizedClickHouse({
        resolveClient: async () => clickHouseQueryClientDouble(),
      }),
    });
    const projection = TraceSummaryFoldProjection.create({
      store: { get: async () => ({ kind: "empty" }), store: async () => {} },
      traceCanonicalisation: TraceCanonicalisationService.create(),
      runtime: createTestRuntime(),
    });
    const read = async (): Promise<TraceSummaryData> => {
      const stored = await repo.findByTraceId({ authorization, traceId: "t1", window: WINDOW });
      const { tenantId: _tenantId, ...state } = stored!;
      return state;
    };
    const written = async (state: TraceSummaryData) => {
      await writer.upsert(state, "tenant-1", 30);
      return insert.mock.calls.at(-1)?.[0]?.values[0];
    };
    return { projection, read, written };
  }

  const spanArrivedAt = (occurredAt: number) => ({ ...createSpanReceivedEvent(), occurredAt });

  /** @scenario "A trace summary records when its first span arrived" */
  it("writes the earliest arrival of its spans, whatever order they fold in", async () => {
    const { projection, written } = harness();
    const later = projection.apply(projection.init(), spanArrivedAt(ARRIVED + 60_000));
    const first = projection.apply(later, spanArrivedAt(ARRIVED));
    const state = projection.apply(first, spanArrivedAt(ARRIVED + 120_000));

    expect((await written(state)).FirstSpanArrivedAtMs).toBe(ARRIVED);
  });

  /** @scenario "A trace summary records when its first span arrived" */
  it("takes an earlier arrival from a span folded past the processing cap", async () => {
    const { projection, written } = harness();
    const first = projection.apply(projection.init(), spanArrivedAt(ARRIVED + 60_000));
    const atCap = { ...first, spanCount: MAX_PROCESSED_SPANS };
    const state = projection.apply(atCap, spanArrivedAt(ARRIVED));

    expect((await written(state)).FirstSpanArrivedAtMs).toBe(ARRIVED);
  });

  /** @scenario "A trace summary records when its first span arrived" */
  it("reads the stored arrival back", async () => {
    const { read } = harness({ ...heavyRow, FirstSpanArrivedAtMs: String(ARRIVED) });

    expect((await read()).firstSpanArrivedAt).toBe(ARRIVED);
  });

  /** @scenario "A summary stored without its first arrival never takes a later span's" */
  it("keeps an unknown arrival unknown when another span is folded", async () => {
    const { projection, read, written } = harness({
      ...heavyRow,
      SpanCount: 1,
      FirstSpanArrivedAtMs: null,
    });
    const state = projection.apply(await read(), spanArrivedAt(ARRIVED));

    expect(state.spanCount).toBe(2);
    expect((await written(state)).FirstSpanArrivedAtMs).toBeNull();
  });
});

describe("given a trace whose summary is read back from storage", () => {
  const projection = TraceSummaryFoldProjection.create({
    store: { get: async () => ({ kind: "empty" }), store: async () => {} },
    traceCanonicalisation: TraceCanonicalisationService.create(),
    runtime: createTestRuntime(),
  });
  const root = createSpanReceivedEvent({
    spanId: "aaaa000000000001",
    name: "support agent",
    attributes: { "langwatch.span.type": "agent" },
  });
  const child = createSpanReceivedEvent({
    spanId: "bbbb000000000002",
    parentSpanId: "aaaa000000000001",
    name: "look up the order",
    attributes: { "langwatch.span.type": "tool" },
    startTimeUnixNano: "1700000001000000000",
  });
  const rename = (state: TraceSummaryData) =>
    projection.handleTraceTraceNameChanged(
      {
        ...root,
        type: TRACE_NAME_CHANGED_EVENT_TYPE,
        version: TRACE_NAME_CHANGED_EVENT_VERSION_LATEST,
        data: { traceId: "t1", newName: "refund gone wrong", changedByUserId: null },
        metadata: {},
      },
      state,
    );

  /** Writes the state as a row and reads that row back, as after the fold cache let it go. */
  async function throughStorage(state: TraceSummaryData): Promise<TraceSummaryData> {
    const insert = vi.fn().mockResolvedValue(undefined);
    await TraceSummaryClickHouseRepository.create({
      resolveClient: async () => clickHouseClientDouble({ insert }),
      clickhouse: new AuthorizedClickHouse({
        resolveClient: async () => clickHouseQueryClientDouble(),
      }),
    }).upsert(state, "tenant-1", 30);
    const written = insert.mock.calls[0]?.[0]?.values[0];
    const { TraceName, RootSpanType, Attributes, SpanCount } = written;
    const row = { ...heavyRow, TraceName, RootSpanType, Attributes, SpanCount };
    const { repo } = makeRepo((sql) => (isResolve(sql) ? [] : [row]));
    const stored = await repo.findByTraceId({
      authorization,
      traceId: "t1",
      window: { fromMs: 0, toMs: 2_000_000_000_000 },
    });
    const { tenantId: _tenantId, ...read } = stored!;
    return read;
  }

  describe("when a child span arrives late", () => {
    /** @scenario "A late child span leaves the trace's name alone" */
    it("keeps the name and the type its root span gave", async () => {
      const stored = await throughStorage(projection.apply(projection.init(), root));

      const state = projection.apply(stored, child);

      expect(state).toMatchObject({
        spanCount: 2,
        traceName: "support agent",
        rootSpanType: "agent",
      });
    });

    /** @scenario "A late child span leaves a user's name alone" */
    it("keeps the name a user gave", async () => {
      const stored = await throughStorage(rename(projection.apply(projection.init(), root)));

      expect(projection.apply(stored, child).traceName).toBe("refund gone wrong");
    });
  });

  describe("when the root span arrives late", () => {
    /** @scenario "A late real root still replaces a fallback name read back from storage" */
    it("takes over from the name a child span gave", async () => {
      const stored = await throughStorage(projection.apply(projection.init(), child));
      expect(stored.traceName).toBe("look up the order");

      const state = projection.apply(stored, root);

      expect(state).toMatchObject({ traceName: "support agent", rootSpanType: "agent" });
      expect(state.attributes).not.toHaveProperty([TRACE_NAME_FALLBACK_ATTRIBUTE]);
    });

    /** @scenario "A late real root leaves a user's name alone" */
    it("keeps the name a user gave in place of a child span's", async () => {
      const stored = await throughStorage(rename(projection.apply(projection.init(), child)));

      expect(projection.apply(stored, root).traceName).toBe("refund gone wrong");
    });
  });
});
