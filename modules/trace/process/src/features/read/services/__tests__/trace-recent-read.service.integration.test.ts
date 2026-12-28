/**
 * The shared trace read over the production schema: how often ten evaluations of one trace select
 * it, with the version taken from what the summary fold itself caches.
 * @see modules/trace/specs/trace-recent-read.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { createTenantId } from "@langwatch/eventing";
import type { RedisConnection } from "@langwatch/redis-client";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it, type MockInstance, vi } from "vitest";

import {
  ownProof,
  ownProofAuthorizer,
} from "../../../../__tests__/support/authorization-proofs.fixture.ts";
import { startedTraceSummary } from "../../../../__tests__/support/trace-summary.fixture.ts";
import { FoldedTraceSummaryReader } from "../../../../app/trace.app.ts";
import { TraceSummaryStore } from "../../../../eventing/trace-summary.store.ts";
import {
  authorizedClickHouseFor,
  traceQueryClientFor,
  traceResolverFor,
} from "../../../../repositories/clickhouse/__tests__/support/authorized-clickhouse.support.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "../../../../repositories/clickhouse/__tests__/support/clickhouse-endpoint.support.ts";
import { ClickHouseTraceRemovalRepository } from "../../../../repositories/clickhouse/clickhouse.trace-removal.repository.ts";
import { TraceSummaryProjectionClickHouseRepository } from "../../../../repositories/clickhouse/trace-summary.repository.ts";
import { RedisTraceSummaryFoldCacheRepository } from "../../../../repositories/redis/redis.trace-summary-fold-cache.repository.ts";
import { TraceCanonicalisationService } from "../../../derivation/services/trace-canonicalisation.service.ts";
import { mappedLegacyRead } from "../../../legacy/repositories/clickhouse/__tests__/support/legacy-trace-mapping.support.ts";
import type { LegacyTraceMappingService } from "../../../legacy/services/legacy-trace-mapping.service.ts";
import { TraceRecentReadService } from "../trace-recent-read.service.ts";

const tenantId = `test-recent-read-${nanoid()}`;
const now = Date.now();
const EVALUATIONS = 10;
const protections = { canSeeCosts: true, canSeeCapturedInput: true, canSeeCapturedOutput: true };

/** The Redis the fold caches in, as a map. */
function redisOverMap(): RedisConnection {
  const entries = new Map<string, string>();
  return createApiFixture<RedisConnection>(
    {
      get: async (key) => entries.get(String(key)) ?? null,
      set: async (key: unknown, value: unknown) => {
        entries.set(String(key), String(value));
        return "OK";
      },
    } as Partial<RedisConnection>,
    "redis",
  );
}

const summaryOf = (traceId: string) =>
  startedTraceSummary({
    traceId,
    spanCount: 2,
    unpricedSpanCount: 0,
    unpricedModels: [],
    outputSpanEndTimeMs: now,
    totalDurationMs: 1200.6,
    timeToFirstTokenMs: 250.4,
    timeToLastTokenMs: 900.5,
    tokensPerSecond: 31.2,
    selectedPromptStartTimeMs: now,
    lastUsedPromptStartTimeMs: now,
    attributes: { "langwatch.origin": "application" },
    occurredAt: now,
    storageAnchorMs: now,
    createdAt: now,
    updatedAt: now + 7,
    LastEventOccurredAt: now,
    idLayout: "v2",
  });

describe.skipIf(!testClickHouseConfigured())("the shared trace read (integration)", () => {
  let ch: ClickHouseClient;
  let querySpy: MockInstance<ClickHouseClient["query"]>;
  let mapping: LegacyTraceMappingService;
  let removals: ClickHouseTraceRemovalRepository;
  let recent: TraceRecentReadService;
  let store: TraceSummaryStore;
  let foldCache: RedisTraceSummaryFoldCacheRepository;

  beforeAll(async () => {
    ch = await startMigratedTraceClickHouse();
    querySpy = vi.spyOn(ch, "query");
    mapping = mappedLegacyRead({
      resolveClickHouseClient: async () => ch,
      clickhouse: authorizedClickHouseFor(ch),
      traceCanonicalisation: TraceCanonicalisationService.create(),
    });
    removals = ClickHouseTraceRemovalRepository.create(traceQueryClientFor(ch));
    foldCache = RedisTraceSummaryFoldCacheRepository.create({
      redis: redisOverMap(),
      ttlSeconds: 300,
    });
    recent = TraceRecentReadService.create({ summaries: foldCache, removals });
    store = TraceSummaryStore.create({
      storage: TraceSummaryProjectionClickHouseRepository.create({
        resolveClient: traceResolverFor(ch),
        clickhouse: authorizedClickHouseFor(ch),
      }),
      defaultRetentionDays: () => 30,
      authorize: ownProofAuthorizer,
    });
    const fold = foldCache.cached(store);
    for (const traceId of ["shared", "single", "apart"]) {
      await ch.insert({
        table: "stored_spans",
        values: ["one", "two"].map((name) => ({
          ProjectionId: `proj-${nanoid()}`,
          TenantId: tenantId,
          TraceId: traceId,
          SpanId: `${traceId}-${name}`,
          Sampled: 1,
          StartTime: new Date(now),
          EndTime: new Date(now + 50),
          DurationMs: 50,
          SpanName: name,
          SpanKind: 1,
          ServiceName: "test-service",
          ResourceAttributes: {},
          SpanAttributes: {},
          StatusCode: 1,
          ScopeName: "test",
          CreatedAt: new Date(now),
          UpdatedAt: new Date(now),
        })),
        format: "JSONEachRow",
        clickhouse_settings: { async_insert: 0, date_time_input_format: "best_effort" },
      });
      await fold.store(summaryOf(traceId), {
        aggregateId: traceId,
        tenantId: createTenantId(tenantId),
      });
    }
    // The fold's rows are inserted asynchronously.
    await vi.waitFor(async () => {
      const stored = await ch.query({
        query: `SELECT count() AS rows FROM trace_summaries WHERE TenantId = {tenantId:String}`,
        query_params: { tenantId },
        format: "JSONEachRow",
      });
      const [counted] = await stored.json<{ rows: number }>();
      if (counted?.rows !== 3) throw new Error("the summaries are not stored yet");
    }, 20_000);
  }, 120_000);

  afterAll(async () => {
    if (!ch) return;
    for (const table of ["trace_summaries", "stored_spans", "trace_removals"]) {
      await ch.command({
        query: `ALTER TABLE ${table} DELETE WHERE TenantId = {tenantId:String}`,
        query_params: { tenantId },
      });
    }
  });

  const read =
    (traceId: string) =>
    ({ occurredAt }: { occurredAt?: { from: number; to: number } }) =>
      mapping.findTracesWithSpans({
        authorization: ownProof({ projectId: tenantId }),
        projectId: tenantId,
        traceIds: [traceId],
        protections,
        occurredAt,
      });
  const ask = (traceId: string) =>
    recent.readTrace({ projectId: tenantId, traceId, protections, read: read(traceId) });

  /** The selects a run sent, those of the small removals table apart. */
  async function selectsOf(run: () => Promise<unknown>) {
    querySpy.mockClear();
    await run();
    const sent = querySpy.mock.calls.map(([{ query }]) => query);
    const removalReads = sent.filter((query) => query.includes("FROM trace_removals\n")).length;
    return { traceReads: sent.length - removalReads, removalReads };
  }
  const tenTimes = <T>(run: () => Promise<T>) =>
    Promise.all(Array.from({ length: EVALUATIONS }, run));

  /** @scenario "A cached summary equals the row it was stored as" */
  it("reads the same summary from the fold's cache as from its row", async () => {
    const lookup = { tenantId, traceId: "single" };
    const fromRow = await FoldedTraceSummaryReader.create({ store }).findSummary(lookup);
    querySpy.mockClear();
    const reader = FoldedTraceSummaryReader.create({ store, cache: foldCache, removals });

    const fromCache = await reader.findSummary(lookup);

    expect(fromCache).toMatchObject({ spanCount: 2, updatedAt: now + 7 });
    expect(fromCache).toMatchObject({ timeToFirstTokenMs: 250, totalDurationMs: 1201 });
    expect(fromRow).toEqual({ ...fromCache, tenantId });
    expect(querySpy).toHaveBeenCalledTimes(1);
  });

  /** @scenario "Ten evaluations of one trace read ClickHouse as often as one" */
  it("selects the trace once for ten evaluations, and not once it is deleted", async () => {
    const before = await selectsOf(() => tenTimes(() => read("apart")({})));
    const one = await selectsOf(() => ask("single"));
    const shared = await selectsOf(async () => {
      const answers = await tenTimes(() => ask("shared"));
      expect(answers.map(([trace]) => trace?.spans.length)).toEqual(Array(EVALUATIONS).fill(2));
    });

    const later = await selectsOf(() => ask("shared"));

    expect({ before, one, shared, later }).toEqual({
      before: { traceReads: 30, removalReads: 0 },
      one: { traceReads: 2, removalReads: 0 },
      shared: { traceReads: 2, removalReads: 1 },
      later: { traceReads: 0, removalReads: 1 },
    });

    await removals.insertRows({
      tenantId,
      rows: [
        {
          tenantId,
          traceId: "shared",
          state: "deleted",
          occurredAt: now,
          removedAt: now,
          removedByUserId: "user-ana",
          eraseAt: null,
          requestId: "request-1",
          updatedAt: now,
        },
      ],
    });
    await expect(ask("shared")).resolves.toEqual([]);
  });
});
