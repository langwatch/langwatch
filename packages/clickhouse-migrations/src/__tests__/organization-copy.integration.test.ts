/** @vitest-environment node */

/**
 * One organization's rows copied between two migrated databases on one server, the target
 * pulling them through remote() as it would from the shared server.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  OrganizationCopyRefusedError,
  OrganizationCopyShortfallError,
} from "../organization-copy.errors.ts";
import type { CopyWindow, OrganizationCopyReport } from "../organization-copy.report.ts";
import { ClickHouseOrganizationCopy } from "../organization-copy.ts";
import { startMigratedTestClickHouses } from "../testing/migrated-test-clickhouse.ts";
import { nativeAddressOf } from "./support/native-address.ts";

const enabled = Boolean(process.env.LANGWATCH_TEST_CLICKHOUSE_URL ?? process.env.CI);
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const TENANTS = ["org_1", "project_a", "project_b"];
/** When the evaluation ran: a cancel row only collapses the row that has its exact OccurredAt. */
const EVALUATED_AT_MS = Date.now();
/**
 * Tables a delta copy to a live target cannot take: rollups projections write with no write-time
 * column, and a table whose rows cancel each other by Sign.
 */
const UNWINDOWABLE = [
  "evaluation_analytics_rollup",
  "trace_analytics_rollup",
  "trace_evaluation_analytics",
];

function serverUrlOf(url: string): URL {
  const server = new URL(url);
  server.pathname = "/";
  return server;
}

async function rows({ client, sql }: { client: ClickHouseClient; sql: string }): Promise<number> {
  const result = await client.query({ query: sql, format: "JSONEachRow" });
  const [row] = await result.json<{ n: string | number }>();
  return Number(row?.n ?? 0);
}

function tableReport({ report, table }: { report: OrganizationCopyReport; table: string }) {
  const found = report.tables.find((entry) => entry.plan.table === table);
  if (found === undefined) throw new Error(`No report for ${table}`);
  return found;
}

describe.skipIf(!enabled)("ClickHouseOrganizationCopy", () => {
  let admin: ClickHouseClient;
  let source: ClickHouseClient;
  let target: ClickHouseClient;
  let sourceDatabase = "";
  let targetDatabase = "";
  let nativeAddress = "";
  let password = "";
  let user = "";

  const copyWith = (
    window: CopyWindow = {},
    excluded: readonly string[] = [],
    targetTakesWrites = true,
    into: ClickHouseClient = target,
    isComparedLater = false,
  ) =>
    ClickHouseOrganizationCopy.create({
      source,
      target: into,
      sourceDatabase,
      targetDatabase,
      access: { address: nativeAddress, secure: false, user, password },
      tenantIds: TENANTS,
      window,
      excluded,
      targetTakesWrites,
      isComparedLater,
    });

  const insertRollup = ({
    tenant,
    spans,
    into = source,
  }: {
    tenant: string;
    spans: number;
    into?: ClickHouseClient;
  }) =>
    into.command({
      query: `INSERT INTO trace_analytics_rollup (TenantId, BucketStart, Model, SpanType, SpanCount) SELECT '${tenant}', toStartOfHour(now64(3)), 'gpt', 'llm', ${spans}`,
    });

  /** One revision of an evaluation, or its cancel row with sign -1. */
  const insertEvaluation = ({ revision, sign }: { revision: number; sign: 1 | -1 }) =>
    source.command({
      query: `INSERT INTO trace_evaluation_analytics (TenantId, TraceId, EvaluationId, OccurredAt, UpdatedAt, TraceOccurredAt, Status, IsGuardrail, Sign, Revision) SELECT 'project_a', 't1', 'e1', at, at, at, ${revision === 1 ? "'scheduled'" : "'processed'"}, false, ${sign}, ${revision} FROM (SELECT fromUnixTimestamp64Milli(${EVALUATED_AT_MS}) AS at)`,
    });

  /** Recent times: the tables' retention TTLs drop old rows as they are written. */
  const insertSummary = ({
    tenant,
    trace,
    hoursAgo,
  }: {
    tenant: string;
    trace: string;
    hoursAgo: number;
  }) =>
    source.command({
      query: `INSERT INTO trace_summaries (TenantId, TraceId, OccurredAt, CreatedAt, UpdatedAt) SELECT '${tenant}', '${trace}', at, at, at FROM (SELECT now64(3) - toIntervalHour(${hoursAgo}) AS at)`,
    });

  beforeAll(async () => {
    const environment = process.env;
    // One server: the target reads the source by remote() on its own native port.
    const [sourceEndpoint, targetEndpoint] = await startMigratedTestClickHouses({
      suite: "organization-copy",
      names: [`source_${RUN}`, `target_${RUN}`],
      environment,
    });
    if (!sourceEndpoint || !targetEndpoint) throw new Error("No migrated test databases");
    sourceDatabase = sourceEndpoint.database;
    targetDatabase = targetEndpoint.database;
    const server = serverUrlOf(sourceEndpoint.url);
    user = decodeURIComponent(server.username) || "default";
    password = decodeURIComponent(server.password);
    admin = createClient({ url: server.toString() });
    nativeAddress = await nativeAddressOf(admin);
    source = createClient({ url: sourceEndpoint.url });
    target = createClient({ url: targetEndpoint.url });

    await insertSummary({ tenant: "project_a", trace: "t1", hoursAgo: 48 });
    await insertSummary({ tenant: "project_b", trace: "t2", hoursAgo: 47 });
    await insertSummary({ tenant: "project_other", trace: "t3", hoursAgo: 46 });
    // Written an hour ago: the full copy takes it and the delta's window takes it again.
    await insertSummary({ tenant: "project_a", trace: "t0", hoursAgo: 1 });
    await insertRollup({ tenant: "project_a", spans: 1 });
  });

  afterAll(async () => {
    if (admin === undefined) return;
    for (const database of [sourceDatabase, targetDatabase]) {
      if (database !== "")
        await admin.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` });
    }
    await Promise.allSettled([admin.close(), source.close(), target.close()]);
  });

  describe("given a migrated source holding two organizations' rows and an empty target", () => {
    /** @scenario "A dry run prints the plan and writes nothing" */
    it("plans the copy with the source rows and writes nothing", async () => {
      const report = await copyWith().plan();

      expect(report.refusals).toEqual([]);
      expect(tableReport({ report, table: "trace_summaries" })).toMatchObject({
        verdict: "planned",
        sourceRows: 3,
        targetRowsBefore: 0,
      });
      expect(tableReport({ report, table: "trace_summaries_id_index" }).plan.action).toBe("refill");
      expect(await rows({ client: target, sql: "SELECT count() AS n FROM trace_summaries" })).toBe(
        0,
      );
    });

    /** @scenario "The copy moves only the organization's rows and verifies them" */
    it("copies only the organization's rows, refills the view's target once and verifies both", async () => {
      const report = await copyWith().copy();

      expect(tableReport({ report, table: "trace_summaries" })).toMatchObject({
        verdict: "match",
        sourceRows: 3,
        targetRowsAfter: 3,
      });
      expect(tableReport({ report, table: "trace_summaries_id_index" })).toMatchObject({
        verdict: "match",
        targetRowsAfter: 3,
      });
      expect(
        await rows({
          client: target,
          sql: "SELECT count() AS n FROM trace_summaries WHERE TenantId = 'project_other'",
        }),
      ).toBe(0);
      expect(
        await rows({ client: target, sql: "SELECT count() AS n FROM trace_summaries_id_index" }),
      ).toBe(3);
    });

    /** @scenario "A second full copy is refused before it writes" */
    it.each([
      ["a copy that compares both servers itself", false],
      ["one whose caller compares them later", true],
    ])("refuses a second full copy before writing a row, for %s", async (_who, isComparedLater) => {
      const error = await copyWith({}, [], true, target, isComparedLater)
        .copy()
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(OrganizationCopyRefusedError);
      expect(error instanceof Error ? error.message : "").toContain("trace_analytics_rollup");
      expect(await rows({ client: target, sql: "SELECT count() AS n FROM trace_summaries" })).toBe(
        3,
      );
    });

    /** @scenario "A delta copy takes only rows written inside its window" */
    it("copies the rows written inside the window, counting nothing twice where it overlaps the full copy", async () => {
      await insertSummary({ tenant: "project_a", trace: "t4", hoursAgo: 0 });
      const since = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();

      const refused = await copyWith({ since })
        .copy()
        .catch((caught: unknown) => caught);
      const report = await copyWith({ since }, UNWINDOWABLE).copy();

      expect(refused).toBeInstanceOf(OrganizationCopyRefusedError);
      expect(refused instanceof Error ? refused.message : "").toContain("trace_analytics_rollup");

      expect(tableReport({ report, table: "trace_summaries" })).toMatchObject({
        verdict: "match",
        sourceRows: 2,
        targetRowsBefore: 1,
        targetRowsAfter: 2,
      });
      expect(
        await rows({ client: target, sql: "SELECT count() AS n FROM trace_summaries FINAL" }),
      ).toBe(4);
      expect(
        await rows({
          client: target,
          sql: "SELECT count() AS n FROM trace_summaries_id_index FINAL",
        }),
      ).toBe(4);
    });

    /** @scenario "A delta copy to a staged server replaces the tables it cannot window" */
    it("replaces the organization's rollup rows on a staged target, as often as it runs", async () => {
      // After the rows the earlier copies took, so only the rollups have anything to do.
      const since = new Date(Date.now() + 1000).toISOString();
      await insertRollup({ tenant: "project_a", spans: 3 });
      await insertRollup({ tenant: "project_b", spans: 4 });
      await insertRollup({ tenant: "project_other", spans: 5 });
      const spansOnTarget = () =>
        rows({
          client: target,
          sql: "SELECT sum(SpanCount) AS n FROM trace_analytics_rollup FINAL",
        });

      await insertEvaluation({ revision: 1, sign: 1 });
      const first = await copyWith({ since }, [], false).copy();
      await insertRollup({ tenant: "project_a", spans: 2 });
      const second = await copyWith({ since }, [], false).copy();

      expect(tableReport({ report: first, table: "trace_analytics_rollup" }).plan).toMatchObject({
        action: "copy",
        replace: true,
      });
      expect(tableReport({ report: second, table: "trace_analytics_rollup" })).toMatchObject({
        verdict: "match",
      });
      // 1 from the full copy, then 3, 4 and 2: the other organization's 5 never arrives.
      expect(await spansOnTarget()).toBe(10);
    });

    /** @scenario "A live delta catches up from the base the last staged delta left" */
    it("adds what shared gained since the last staged delta to the live route, once", async () => {
      // The route goes live: the target takes rows of its own, shared took more before the flip.
      await insertRollup({ tenant: "project_a", spans: 7, into: target });
      await insertRollup({ tenant: "project_b", spans: 6 });
      await insertEvaluation({ revision: 1, sign: -1 });
      await insertEvaluation({ revision: 2, sign: 1 });
      const since = new Date(Date.now() + 1000).toISOString();

      const report = await copyWith({ since }).copy();
      const again = await copyWith({ since }).copy();

      expect(tableReport({ report, table: "trace_analytics_rollup" }).plan).toMatchObject({
        catchUp: { kind: "negate-sums" },
      });
      // 10 before the flip, 7 the live route wrote, 6 shared took before the flip.
      expect(
        await rows({
          client: target,
          sql: "SELECT sum(SpanCount) AS n FROM trace_analytics_rollup FINAL",
        }),
      ).toBe(23);
      expect(
        await rows({
          client: target,
          sql: "SELECT max(Revision) * 10 + count() AS n FROM trace_evaluation_analytics FINAL WHERE EvaluationId = 'e1'",
        }),
      ).toBe(21);
      // The catch-up marked the rollup done, so a second run skips it instead of adding it again.
      expect(tableReport({ report: again, table: "trace_analytics_rollup" }).verdict).toBe(
        "skipped",
      );
      expect(
        await rows({
          client: target,
          sql: "SELECT sum(SpanCount) AS n FROM trace_analytics_rollup FINAL",
        }),
      ).toBe(23);
    });

    /** @scenario "A closed window that ends short fails the copy" */
    it("fails a closed window when the target ends up with fewer rows than the source", async () => {
      await insertSummary({ tenant: "project_a", trace: "t5", hoursAgo: 0 });
      // A target that drops the trace_summaries insert, as a lost write would.
      const lossy = new Proxy(target, {
        get(client, property) {
          const value: unknown = Reflect.get(client, property, client);
          if (property !== "command" || typeof value !== "function") return value;
          return (params: { query: string }) =>
            params.query.startsWith("INSERT INTO") && params.query.includes("`trace_summaries`")
              ? Promise.resolve({ query_id: "dropped" })
              : value.call(client, params);
        },
      });
      const window = {
        since: new Date(Date.now() - 60 * 1000).toISOString(),
        until: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      };

      const error = await copyWith(window, UNWINDOWABLE, true, lossy)
        .copy()
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(OrganizationCopyShortfallError);
      expect(
        error instanceof OrganizationCopyShortfallError ? error.report.shortfalls : [],
      ).toEqual(["trace_summaries"]);
    });

    /** @scenario "A target missing a column is refused before any row is written" */
    it("refuses a copy into a target that lacks a column the source has", async () => {
      await source.command({
        query: "ALTER TABLE trace_summaries ADD COLUMN IF NOT EXISTS CopyProbe String DEFAULT ''",
      });
      try {
        const error = await copyWith({ since: new Date().toISOString() }, UNWINDOWABLE)
          .copy()
          .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(OrganizationCopyRefusedError);
        expect(error instanceof Error ? error.message : "").toContain(
          "trace_summaries: the target lacks columns CopyProbe",
        );
      } finally {
        await source.command({
          query: "ALTER TABLE trace_summaries DROP COLUMN IF EXISTS CopyProbe",
        });
      }
    });
  });
});
