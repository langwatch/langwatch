/**
 * A search that names its trace ids: the hidden-origin lookup reads only those, and the answer
 * is the one the whole-window lookup gives.
 * @see specs/traces-v2/origin-badge-filter.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import type { TracesForProjectResult } from "@langwatch/trace-contract";
import { LANGY_TRACE_ORIGIN } from "@langwatch/trace-contract";
import { nanoid } from "nanoid";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";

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

const tenantId = `test-named-traces-${nanoid()}`;
const otherTenantId = `test-named-traces-other-${nanoid()}`;
const HOUR = 60 * 60 * 1000;
const now = Date.now();
const window = { startDate: now - 2 * HOUR, endDate: now + HOUR };
const OTHER_TRACES = 60_000;

/** Each trace's analytics rows, oldest first; `occurredBy` files a row late or early. */
const TRACES: Record<string, { origin: string; occurredBy: number }[]> = {
  "nt-visible": [{ origin: "", occurredBy: 0 }],
  "nt-visible-named": [{ origin: "application", occurredBy: 0 }],
  "nt-hidden": [{ origin: LANGY_TRACE_ORIGIN, occurredBy: 0 }],
  "nt-moved-away": [
    { origin: LANGY_TRACE_ORIGIN, occurredBy: 5 },
    { origin: LANGY_TRACE_ORIGIN, occurredBy: 3 },
    { origin: "application", occurredBy: 0 },
  ],
  "nt-moved-to": [
    { origin: "application", occurredBy: 5 },
    { origin: "", occurredBy: 3 },
    { origin: LANGY_TRACE_ORIGIN, occurredBy: 0 },
  ],
  "nt-late-hidden": [
    { origin: "", occurredBy: 0 },
    { origin: LANGY_TRACE_ORIGIN, occurredBy: 12 * HOUR },
  ],
  "nt-late-visible": [
    { origin: LANGY_TRACE_ORIGIN, occurredBy: 0 },
    { origin: "", occurredBy: -12 * HOUR },
  ],
  "nt-no-analytics": [],
};
const LISTED = [
  "nt-late-visible",
  "nt-moved-away",
  "nt-no-analytics",
  "nt-visible",
  "nt-visible-named",
];

let ch: ClickHouseClient;
let service: LegacyTraceMappingService;
let querySpy: MockInstance<ClickHouseClient["query"]>;

const INSERT = {
  format: "JSONEachRow",
  clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
} as const;

function summaryRow({ tenant, traceId }: { tenant: string; traceId: string }) {
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: tenant,
    TraceId: traceId,
    Version: "v1",
    Attributes: {},
    OccurredAt: new Date(now),
    CreatedAt: new Date(now),
    UpdatedAt: new Date(now),
    ComputedIOSchemaVersion: "v1",
    ComputedInput: "in",
    ComputedOutput: "out",
    TotalDurationMs: 100,
    SpanCount: 1,
    ContainsErrorStatus: false,
    ContainsOKStatus: true,
    Models: [],
    TotalCost: 0,
  };
}

async function search({
  traceIds,
  scoped,
  pageSize = 100,
  dateField = "occurred",
}: {
  traceIds: string[];
  scoped: boolean;
  pageSize?: number;
  dateField?: "occurred" | "updated";
}): Promise<{ ids: string[]; totalHits: number }> {
  const authorization = ownProof({ projectId: tenantId });
  const result = await service.listAllTracesForProject(
    { projectId: tenantId, ...window, filters: {}, pageSize, traceIds } as never,
    openProtections,
    {
      dateField,
      filterWhere: andFilterConditions(
        findHiddenOriginConditions({
          hiddenOrigins: [LANGY_TRACE_ORIGIN],
          timeRange: { from: window.startDate, to: window.endDate },
          dateField,
          ...(scoped ? { traceIds } : {}),
        }),
      ),
      authorization,
      ownRead: authorization,
    },
  );
  const { groups, totalHits } = result as TracesForProjectResult;
  return {
    ids: groups
      .flat()
      .map((trace) => trace.trace_id)
      .toSorted(),
    totalHits,
  };
}

/** The statements sent since the last clear whose text holds `part`. */
const statementsWith = (part: string) =>
  querySpy.mock.calls.filter(([{ query }]) => query.includes(part));

/** The rows ClickHouse says it read to find the page of the last search. */
async function rowsReadForPage(): Promise<number> {
  const index = querySpy.mock.calls.findIndex(([{ query }]) => query.includes("SELECT s.TraceId"));
  const result = await querySpy.mock.results[index]?.value;
  const summary = JSON.parse(String(result?.response_headers["x-clickhouse-summary"] ?? "{}"));
  return Number(summary.read_rows);
}

describe.skipIf(!clickHouseConfigured)("a trace search that names its ids (integration)", () => {
  beforeAll(async () => {
    ch = await startMigratedTraceClickHouse();
    querySpy = vi.spyOn(ch, "query");
    service = mappedLegacyRead({
      resolveClickHouseClient: async () => ch,
      traceCanonicalisation: TraceCanonicalisationService.create(),
    });

    const names = Object.keys(TRACES);
    await ch.insert({
      table: "trace_summaries",
      values: names.map((traceId) => summaryRow({ tenant: tenantId, traceId })),
      ...INSERT,
    });
    // One insert per version: rows of one insert under one sort key would collapse.
    for (const [traceId, versions] of Object.entries(TRACES)) {
      for (const [index, { origin, occurredBy }] of versions.entries()) {
        await ch.insert({
          table: "trace_analytics",
          values: [
            {
              TenantId: tenantId,
              TraceId: traceId,
              Version: "v1",
              OccurredAt: new Date(now + occurredBy),
              CreatedAt: new Date(now),
              UpdatedAt: new Date(now + index * 1000),
              Origin: origin,
            },
          ],
          ...INSERT,
        });
      }
    }
    // The same id in another project, there one of Langy's own turns.
    await ch.insert({
      table: "trace_analytics",
      values: [
        {
          TenantId: otherTenantId,
          TraceId: "nt-visible",
          Version: "v1",
          OccurredAt: new Date(now),
          CreatedAt: new Date(now),
          UpdatedAt: new Date(now + HOUR),
          Origin: LANGY_TRACE_ORIGIN,
        },
      ],
      ...INSERT,
    });
    await ch.command({
      query: `INSERT INTO trace_analytics (TenantId, TraceId, Version, OccurredAt, CreatedAt, UpdatedAt, Origin)
        SELECT {tenantId:String}, concat('nt-other-', toString(number)), 'v1', at, at, at, 'application'
        FROM (SELECT number, fromUnixTimestamp64Milli({now:Int64}) - toIntervalMillisecond(number % 3600000) AS at
              FROM numbers({total:UInt32}))`,
      query_params: { tenantId, now, total: OTHER_TRACES },
    });
  }, 120_000);

  beforeEach(() => {
    querySpy.mockClear();
  });

  afterAll(async () => {
    if (!ch) return;
    for (const table of ["trace_summaries", "trace_analytics"]) {
      for (const tenant of [tenantId, otherTenantId]) {
        await ch.command({
          query: `ALTER TABLE ${table} DELETE WHERE TenantId = {tenant:String}`,
          query_params: { tenant },
        });
      }
    }
  });

  describe.each(["occurred", "updated"] as const)("given a search on the %s axis", (dateField) => {
    const names = Object.keys(TRACES);

    /** @scenario "A search that names its traces checks only those for a hidden origin" */
    it.each(
      [
        ...names.map((traceId) => [traceId]),
        ["nt-visible", "nt-hidden"],
        ["nt-hidden", "nt-moved-to"],
        ["nt-moved-away", "nt-moved-to", "nt-late-hidden", "nt-late-visible"],
        ["nt-visible", "nt-not-a-trace"],
        names,
      ].map((traceIds) => ({ traceIds })),
    )("answers as the whole-window lookup does for $traceIds", async ({ traceIds }) => {
      const scoped = await search({ traceIds, scoped: true, dateField });
      const whole = await search({ traceIds, scoped: false, dateField });

      expect(scoped).toEqual(whole);
      expect(scoped.ids).toEqual(LISTED.filter((traceId) => traceIds.includes(traceId)));
    });
  });

  describe("given many other traces in the window", () => {
    /** @scenario "A search that names its traces checks only those for a hidden origin" */
    it("does not read the other traces' analytics rows", async () => {
      await search({ traceIds: ["nt-visible"], scoped: false });
      const whole = await rowsReadForPage();
      querySpy.mockClear();
      await search({ traceIds: ["nt-visible"], scoped: true });
      const scoped = await rowsReadForPage();

      expect(whole).toBeGreaterThan(OTHER_TRACES);
      expect(scoped).toBeLessThan(OTHER_TRACES / 2);
    });
  });

  describe("given a selection of several thousand traces", () => {
    /** @scenario "A search that names its traces checks only those for a hidden origin" */
    it("lists and counts the ones that show", async () => {
      const unknown = Array.from({ length: 3_000 - LISTED.length }, (_, index) =>
        String(index).padStart(32, "0"),
      );
      const { ids, totalHits } = await search({ traceIds: [...LISTED, ...unknown], scoped: true });

      expect(ids).toEqual(LISTED);
      expect(totalHits).toBe(LISTED.length);
    });
  });

  describe("given no more named ids than the page holds", () => {
    /** @scenario "A search whose named traces fit on one page counts them from that page" */
    it("counts from the page and reads no separate count", async () => {
      const { ids, totalHits } = await search({
        traceIds: ["nt-visible", "nt-hidden", "nt-moved-away"],
        scoped: true,
        pageSize: 3,
      });

      expect(ids).toEqual(["nt-moved-away", "nt-visible"]);
      expect(totalHits).toBe(2);
      expect(statementsWith("as total")).toEqual([]);
    });
  });

  describe("given more named ids than the page holds", () => {
    /** @scenario "A search whose named traces fit on one page counts them from that page" */
    it("still counts every trace the search matches", async () => {
      const { ids, totalHits } = await search({ traceIds: LISTED, scoped: true, pageSize: 2 });

      expect(ids).toHaveLength(2);
      expect(totalHits).toBe(LISTED.length);
      expect(statementsWith("as total")).toHaveLength(1);
    });
  });
});
