/**
 * @vitest-environment node
 * spans reads stored_spans with FINAL, which merges every version in the partitions a bound keeps.
 * Bounded below on StartTime, the version column, the executor sends it to spans__floor, which
 * filters before the merge; each read's rows are pinned to what the whole-history view returns.
 * @see specs/lwql/dedup-floor.feature
 */
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { floorLangWatchQLDedup } from "../../rules/lwql-dedup-floor.rules.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import {
  expectRestrictedIdentity,
  type LangWatchQLClickHouseHarness,
  startLangWatchQLClickHouse,
  TENANT_A,
} from "./lwql-clickhouse-harness.ts";

const viewProvisioning = LangWatchQLViewProvisioningService.create();
const VIEWS = LWQL_VIEW_CATALOG.filter((view) => view.name === "spans");

const TENANT = TENANT_A.tenantId;
const DAY = 86_400_000;
const PERIOD_END = Math.floor(Date.now() / DAY) * DAY;
const PERIOD_START = PERIOD_END - 7 * DAY;
const at = (time: number) => new Date(time).toISOString().slice(0, 23).replace("T", " ");
const PARAMETERS = {
  dashboard_context_period_start: at(PERIOD_START).slice(0, 19),
  dashboard_context_period_end: at(PERIOD_END).slice(0, 19),
};
const START = "{dashboard_context_period_start:DateTime}";
const END = "{dashboard_context_period_end:DateTime}";

/** Each span's versions, in insert order; a version's day is its StartTime. */
const SPANS: Record<string, { day: number; mark: string }[]> = {
  "s-single": [{ day: 1, mark: "latest" }],
  "s-before": [
    { day: -1, mark: "older" },
    { day: 2, mark: "latest" },
  ],
  "s-after": [
    { day: 3, mark: "older" },
    { day: 8, mark: "latest" },
  ],
  "s-early": [
    { day: -3, mark: "older" },
    { day: -2, mark: "latest" },
  ],
  "s-tie": [
    { day: 4, mark: "first" },
    { day: 4, mark: "second" },
  ],
};
const SPAN_IDS = Object.keys(SPANS)
  .map((id) => `'${id}'`)
  .join(", ");

/** The `n`th version of every span that has one, so each insert lands as its own part. */
function versionRows(n: number): Record<string, unknown>[] {
  return Object.entries(SPANS).flatMap(([id, versions]) => {
    const version = versions[n];
    if (!version) return [];
    const start = PERIOD_START + version.day * DAY;
    return [
      {
        TenantId: TENANT,
        TraceId: `trace-${id}`,
        SpanId: id,
        StartTime: at(start),
        EndTime: at(start + 1_000),
        DurationMs: 1_000,
        SpanName: "llm",
        ServiceName: "lwql-spans-floor",
        SpanAttributes: { "lwql.test.mark": version.mark },
      },
    ];
  });
}

describe("given spans whose versions sit before, inside and after the window", () => {
  let harness: LangWatchQLClickHouseHarness;
  let client: ClickHouseClient;

  async function rows(sql: string): Promise<Record<string, unknown>[]> {
    const result = await client.query({
      query: sql,
      query_params: PARAMETERS,
      format: "JSONEachRow",
    });
    return result.json<Record<string, unknown>>();
  }

  /** The rows as written (FINAL over every version) and as the executor sends the statement. */
  async function both(sql: string) {
    const sent = floorLangWatchQLDedup({ sql, database: harness.names.database, views: VIEWS });
    return { written: await rows(sql), sent: await rows(sent), isFloored: sent !== sql };
  }

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({ suite: "spans-floor", facts: "migrated" });
    const { names, factDatabase: facts } = harness;
    await harness.applyAsAdmin(
      viewProvisioning.setupStatements({
        names,
        sourceDatabase: facts,
        views: VIEWS,
        dedup: SHIPPED_LWQL_DEDUP,
      }),
    );
    await harness.applyAccessModel({ views: VIEWS, sourceDatabase: facts });
    const depth = Math.max(...Object.values(SPANS).map((versions) => versions.length));
    for (let n = 0; n < depth; n++) {
      await harness.admin.insert({
        table: `${facts}.stored_spans`,
        format: "JSONEachRow",
        values: versionRows(n),
      });
    }
    client = createClient({
      ...harness.restrictedConnection(),
      database: names.database,
      clickhouse_settings: { [names.tenantSetting]: harness.tenantA.keyHash },
    });
    await expectRestrictedIdentity({ client, names });
  }, 600_000);

  afterAll(async () => {
    await client?.close();
    await harness?.stop();
  });

  /** @scenario "A spans read bounded below on StartTime merges only the versions from it" */
  it("returns each span's latest version in the window, as the view as written does", async () => {
    const { written, sent, isFloored } = await both(
      `SELECT SpanId, SpanAttributes['lwql.test.mark'] AS mark FROM spans ` +
        `WHERE StartTime >= ${START} AND StartTime < ${END} AND SpanId IN (${SPAN_IDS}) ` +
        `ORDER BY SpanId`,
    );

    expect(written).toContainEqual({ SpanId: "s-before", mark: "latest" });
    expect(written).toContainEqual({ SpanId: "s-single", mark: "latest" });
    expect(written).not.toContainEqual({ SpanId: "s-before", mark: "older" });
    expect(written.filter(({ SpanId }) => SpanId === "s-early")).toEqual([]);
    expect(written.filter(({ SpanId }) => SpanId === "s-tie")).toHaveLength(1);
    expect(isFloored).toBe(true);
    expect(sent).toEqual(written);
  });

  /** @scenario "A spans read bounded below on StartTime merges only the versions from it" */
  it("returns the whole-history rows for a bound on EndTime, sent as written", async () => {
    const { written, sent, isFloored } = await both(
      `SELECT SpanId, SpanAttributes['lwql.test.mark'] AS mark FROM spans ` +
        `WHERE EndTime >= ${START} AND SpanId IN (${SPAN_IDS}) ORDER BY SpanId`,
    );

    const ids = [...new Set(written.map(({ SpanId }) => String(SpanId)))];
    expect(ids).toEqual(["s-after", "s-before", "s-single", "s-tie"]);
    expect(isFloored).toBe(false);
    expect(sent).toEqual(written);
  });
});
