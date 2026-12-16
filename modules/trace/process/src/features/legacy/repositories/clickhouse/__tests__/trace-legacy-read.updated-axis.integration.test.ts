/**
 * Tests updated date-axis pagination deduplicates on global latest before applying cursor,
 * ensuring each trace appears exactly once across pages.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import type {
  GetAllTracesForProjectInput,
  TracesForProjectResult,
} from "@langwatch/trace-contract";
import { explorerHiddenOrigins, LANGY_TRACE_ORIGIN } from "@langwatch/trace-contract";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ownProof } from "../../../../../__tests__/support/authorization-proofs.fixture.ts";
import { openProtections } from "../../../../../repositories/clickhouse/__tests__/open-protections.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "../../../../../repositories/clickhouse/__tests__/support/clickhouse-endpoint.support.ts";
import {
  andFilterConditions,
  findHiddenOriginConditions,
} from "../../../../../rules/trace-filter-hidden-origins.rules.ts";
import { TraceCanonicalisationService } from "../../../../derivation/services/trace-canonicalisation.service.ts";
import type { LegacyTraceMappingService } from "../../../services/legacy-trace-mapping.service.ts";
import { mappedLegacyRead } from "./support/legacy-trace-mapping.support.ts";

const clickHouseConfigured = testClickHouseConfigured();

const tenantId = `test-updated-axis-${nanoid()}`;
const now = Date.now();
const SECOND = 1000;
const ONE_DAY = 24 * 60 * 60 * 1000;

// Distinct traces, each inserted as MULTIPLE versions (same TraceId, same
// OccurredAt, increasing UpdatedAt) — exactly what re-ingestion / late
// evaluations / metadata patches produce. The latest-UpdatedAt version is the
// one the dedup must keep, and its UpdatedAt is the updated-axis sort key.
const traceA = `trace-a-${nanoid()}`;
const traceB = `trace-b-${nanoid()}`;
const traceC = `trace-c-${nanoid()}`;
// Its latest version moved AFTER the query window; an older version sits inside
// it. Global-max dedup must EXCLUDE it (in-window-max dedup would wrongly keep
// it, re-emitting it in a later CDC window).
const traceLateBumped = `trace-late-${nanoid()}`;
// Isolated tenant for the filter-drift regression: a trace whose STALE version
// matches a search term the LATEST version no longer does. On the updated axis
// the filter must evaluate on the latest version (dedup-first-then-filter), so
// the trace is excluded. Separate tenant to not perturb the ordering assertions.
const filterTenant = `test-filter-drift-${nanoid()}`;
const traceFilterDrift = `trace-drift-${nanoid()}`;
// Isolated tenant for the hidden-origin regression (#10121): both traces occurred
// three days before the window and were updated inside it.
const hiddenTenant = `test-hidden-updated-${nanoid()}`;
const customerEarly = `trace-customer-early-${nanoid()}`;
const langyEarly = `trace-langy-early-${nanoid()}`;

// Latest UpdatedAt per in-window trace → expected updated-axis order (desc).
const latest: Record<string, number> = {
  [traceA]: now - 20 * SECOND,
  [traceB]: now - 10 * SECOND,
  [traceC]: now - 15 * SECOND,
};
const expectedOrder = [traceB, traceC, traceA];

function makeTraceSummaryRow(traceId: string, updatedAt: number) {
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: tenantId,
    TraceId: traceId,
    Version: "v1",
    Attributes: {},
    // OccurredAt is constant and irrelevant on the updated axis — what varies,
    // and what we page by, is UpdatedAt.
    OccurredAt: new Date(now),
    CreatedAt: new Date(now),
    UpdatedAt: new Date(updatedAt),
    ComputedIOSchemaVersion: "v1",
    ComputedInput: JSON.stringify({ type: "text", value: "in" }),
    ComputedOutput: JSON.stringify({ type: "text", value: "out" }),
    TimeToFirstTokenMs: null,
    TimeToLastTokenMs: null,
    TotalDurationMs: 100,
    TokensPerSecond: null,
    SpanCount: 1,
    ContainsErrorStatus: false,
    ContainsOKStatus: true,
    ErrorMessage: null,
    Models: [],
    TotalCost: 0,
    TokensEstimated: false,
    TotalPromptTokenCount: null,
    TotalCompletionTokenCount: null,
    OutputFromRootSpan: false,
    OutputSpanEndTimeMs: 0,
    BlockedByGuardrail: false,
    SatisfactionScore: null,
    TopicId: null,
    SubTopicId: null,
    HasAnnotation: null,
  };
}

function makeQueryInput(
  overrides: Partial<GetAllTracesForProjectInput> = {},
): GetAllTracesForProjectInput {
  return {
    projectId: tenantId,
    // Window applies to UpdatedAt on the updated axis; the in-window traces all
    // fall inside, the late-bumped trace's latest version is past endDate.
    startDate: now - 60 * SECOND,
    endDate: now + 60 * SECOND,
    filters: {},
    pageSize: 100,
    sortDirection: "desc",
    ...overrides,
  } as GetAllTracesForProjectInput;
}

let ch: ClickHouseClient;
let service: LegacyTraceMappingService;

async function insert(values: Record<string, unknown>[]) {
  await ch.insert({
    table: "trace_summaries",
    values,
    format: "JSONEachRow",
    clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
  });
}

async function fetchUpdatedAxisPage(
  pageSize: number,
  scrollId?: string | null,
): Promise<TracesForProjectResult> {
  const results = await service.listAllTracesForProject(
    makeQueryInput({ pageSize }),
    openProtections,
    {
      downloadMode: true,
      dateField: "updated",
      scrollId,
      ownRead: ownProof({ projectId: tenantId }),
    },
  );
  expect(results).not.toBeNull();
  return results as TracesForProjectResult;
}

function traceIdsOf(result: TracesForProjectResult): string[] {
  return result.groups.flat().map((t) => t.trace_id);
}

describe.skipIf(!clickHouseConfigured)("updated date-axis pagination (integration)", () => {
  beforeAll(async () => {
    if (!clickHouseConfigured) return;
    ch = await startMigratedTraceClickHouse();
    service = mappedLegacyRead({
      resolveClickHouseClient: async () => ch,
      traceCanonicalisation: TraceCanonicalisationService.create(),
    });

    // Each in-window trace has several versions with increasing UpdatedAt — the
    // dedup must collapse them to the latest. An earlier version of B sits BETWEEN
    // C's and A's latest, so a pre-dedup keyset seek (raw UpdatedAt) would
    // mis-place it. The late-bumped trace has an in-window version plus a much
    // later one that the global-max dedup must use to exclude it.
    await insert([
      makeTraceSummaryRow(traceA, now - 40 * SECOND),
      makeTraceSummaryRow(traceA, latest[traceA] as number),
      makeTraceSummaryRow(traceB, now - 18 * SECOND),
      makeTraceSummaryRow(traceB, latest[traceB] as number),
      makeTraceSummaryRow(traceC, now - 30 * SECOND),
      makeTraceSummaryRow(traceC, latest[traceC] as number),
      makeTraceSummaryRow(traceLateBumped, now - 25 * SECOND),
      makeTraceSummaryRow(traceLateBumped, now + ONE_DAY),
    ]);

    // Filter-drift trace (isolated tenant): stale version contains "needle", the
    // latest version does not. Both in-window. On the updated axis the search
    // must run on the LATEST version → "needle" excludes it, "moved" includes it.
    await insert([
      {
        ...makeTraceSummaryRow(traceFilterDrift, now - 30 * SECOND),
        TenantId: filterTenant,
        ComputedInput: JSON.stringify({
          type: "text",
          value: "needle in the older version",
        }),
      },
      {
        ...makeTraceSummaryRow(traceFilterDrift, now - 10 * SECOND),
        TenantId: filterTenant,
        ComputedInput: JSON.stringify({
          type: "text",
          value: "moved on in the latest version",
        }),
      },
    ]);

    const occurredEarly = new Date(now - 3 * ONE_DAY);
    const early = [
      { traceId: customerEarly, origin: "" },
      { traceId: langyEarly, origin: LANGY_TRACE_ORIGIN },
    ];
    await insert(
      early.map(({ traceId, origin }) => ({
        ...makeTraceSummaryRow(traceId, now - 5 * SECOND),
        TenantId: hiddenTenant,
        OccurredAt: occurredEarly,
        Attributes: origin ? { "langwatch.origin": origin } : {},
      })),
    );
    await ch.insert({
      table: "trace_analytics",
      values: early.map(({ traceId, origin }) => ({
        TenantId: hiddenTenant,
        TraceId: traceId,
        Version: "v1",
        OccurredAt: occurredEarly,
        CreatedAt: occurredEarly,
        UpdatedAt: new Date(now - 5 * SECOND),
        Origin: origin,
      })),
      format: "JSONEachRow",
      clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
    });
  }, 60_000);

  afterAll(async () => {
    if (!ch) return;
    for (const t of [tenantId, filterTenant, hiddenTenant]) {
      await ch.exec({
        query: "ALTER TABLE trace_summaries DELETE WHERE TenantId = {tenantId:String}",
        query_params: { tenantId: t },
      });
    }
    await ch.exec({
      query: "ALTER TABLE trace_analytics DELETE WHERE TenantId = {tenantId:String}",
      query_params: { tenantId: hiddenTenant },
    });
  });

  describe("given traces inserted as multiple versions", () => {
    describe("when fetched in a single page on the updated axis", () => {
      /** @scenario Updated axis returns everything modified within the window */
      it("collapses each trace to its latest version, ordered by UpdatedAt desc", async () => {
        const page = await fetchUpdatedAxisPage(100);

        // Each in-window trace appears once — not once per version.
        expect(traceIdsOf(page)).toEqual(expectedOrder);

        // The surviving version is the global latest (max UpdatedAt).
        for (const trace of page.groups.flat()) {
          expect(trace.timestamps.updated_at).toBe(latest[trace.trace_id]);
        }
      });

      it("excludes a trace whose latest version moved past the window", async () => {
        const page = await fetchUpdatedAxisPage(100);
        // traceLateBumped has an in-window version (now-25s) but its global max
        // (now + 1 day) is outside the window — global-max dedup drops it.
        expect(traceIdsOf(page)).not.toContain(traceLateBumped);
      });
    });
  });

  describe("given more in-window traces than fit on one page", () => {
    describe("when paginating the updated axis via scrollId", () => {
      /** @scenario Updated axis pagination is complete and at-least-once */
      /** @scenario Projection works with keyset cursor pagination */
      it("returns every trace exactly once across pages, with no duplicates or skips", async () => {
        const seen: string[] = [];
        let scrollId: string | undefined;
        // pageSize 2 over 3 in-window traces → page 1 (B, C) + page 2 (A).
        for (let guard = 0; guard < 5; guard++) {
          const page = await fetchUpdatedAxisPage(2, scrollId);
          seen.push(...traceIdsOf(page));
          scrollId = page.scrollId;
          if (!scrollId) break;
        }

        expect(seen).toEqual(expectedOrder);
        expect(new Set(seen).size).toBe(seen.length);
        expect(seen).not.toContain(traceLateBumped);
      });
    });
  });

  // Regression for the dedup-then-filter fix: filters/search must evaluate on
  // the trace's LATEST version, not any stale version. Before the fix, a stale
  // version matching the search would wrongly include the trace.
  describe("given a trace whose latest version no longer matches a search term", () => {
    const fetchDrift = (query: string) =>
      service.listAllTracesForProject(
        makeQueryInput({ projectId: filterTenant, query }),
        openProtections,
        {
          downloadMode: true,
          dateField: "updated",
          ownRead: ownProof({ projectId: tenantId }),
        },
      );

    describe("when the search term only matches the stale version", () => {
      it("excludes the trace (search runs on the latest version)", async () => {
        const res = await fetchDrift("needle");
        expect(res).not.toBeNull();
        expect((res as TracesForProjectResult).groups.flat().map((t) => t.trace_id)).not.toContain(
          traceFilterDrift,
        );
      });
    });

    describe("when the search term matches the latest version", () => {
      it("includes the trace", async () => {
        const res = await fetchDrift("moved");
        expect(res).not.toBeNull();
        expect((res as TracesForProjectResult).groups.flat().map((t) => t.trace_id)).toContain(
          traceFilterDrift,
        );
      });
    });
  });
  describe("given Langy's turn occurred before the window and was updated inside it", () => {
    /** @scenario "A search by last update still hides Langy's turns that occurred earlier" */
    it("leaves Langy's turn out and keeps the customer trace", async () => {
      const input = makeQueryInput({ projectId: hiddenTenant });
      const filterWhere = andFilterConditions(
        findHiddenOriginConditions({
          hiddenOrigins: explorerHiddenOrigins(""),
          timeRange: { from: input.startDate, to: input.endDate },
          dateField: "updated",
        }),
      );
      const res = await service.listAllTracesForProject(input, openProtections, {
        downloadMode: true,
        dateField: "updated",
        filterWhere,
        authorization: ownProof({ projectId: hiddenTenant }),
        ownRead: ownProof({ projectId: hiddenTenant }),
      });

      expect(res).not.toBeNull();
      const ids = (res as TracesForProjectResult).groups.flat().map((t) => t.trace_id);
      expect(ids).toEqual([customerEarly]);
      expect((res as TracesForProjectResult).totalHits).toBe(1);
    });

    /** @scenario "Hiding Langy's turns does not read every trace's attributes" */
    it("counts and pages without reading any trace's attributes", async () => {
      const input = makeQueryInput({ projectId: hiddenTenant });
      await service.listAllTracesForProject(input, openProtections, {
        dateField: "updated",
        filterWhere: andFilterConditions(
          findHiddenOriginConditions({
            hiddenOrigins: explorerHiddenOrigins(""),
            timeRange: { from: input.startDate, to: input.endDate },
            dateField: "updated",
          }),
        ),
        authorization: ownProof({ projectId: hiddenTenant }),
        ownRead: ownProof({ projectId: hiddenTenant }),
      });
      await ch.exec({ query: "SYSTEM FLUSH LOGS" });

      const result = await ch.query({
        query: `SELECT columns FROM system.query_log
          WHERE type = 'QueryFinish' AND event_time > now() - INTERVAL 5 MINUTE
            AND query LIKE {tenant:String} AND query NOT LIKE '%ts.SpanCount AS%'
            AND arrayExists((t) -> endsWith(t, '.trace_summaries'), tables)`,
        query_params: { tenant: `%${hiddenTenant}%` },
        format: "JSONEachRow",
      });
      const countAndPageIds = await result.json<{ columns: string[] }>();

      expect(countAndPageIds.length).toBeGreaterThan(0);
      for (const { columns } of countAndPageIds) {
        expect(columns.filter((c) => c.endsWith("trace_summaries.Attributes"))).toEqual([]);
        expect(columns.some((c) => c.endsWith("trace_analytics.Origin"))).toBe(true);
      }
    });
  });
});
