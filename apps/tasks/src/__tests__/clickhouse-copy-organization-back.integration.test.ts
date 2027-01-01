/**
 * The copy back task over a real Postgres and ClickHouse, before and after the flip back, its own
 * Postgres client under the tenancy guard the tasks executable uses.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 * @vitest-environment node
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { startMigratedTestClickHouses } from "@langwatch/clickhouse-migrations/testing";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  PrismaTenancyGuardService,
  type PrismaConnection,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { createTestLogger } from "@langwatch/test-harness";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { clickhouseCopyOrganization } from "../clickhouse-copy-organization.ts";

/** The fixtures span two organizations, so no tenancy scope applies to them. */
class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const CH_URL = process.env.LANGWATCH_TEST_CLICKHOUSE_URL;
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const ORG = `organization_backacme${RUN}`;
const OTHER_ORG = `organization_backglobex${RUN}`;
const PROJECT = `project_backacme${RUN}`;
const OTHER_PROJECT = `project_backglobex${RUN}`;

describe.skipIf(!DB_URL || !CH_URL)("clickhouse-copy-organization-back task", () => {
  let fixtures: PrismaConnection | undefined;
  let guarded: PrismaConnection | undefined;
  let prisma: PrismaClient;
  let admin: ClickHouseClient | undefined;
  let sharedUrl = "";
  let ownUrl = "";
  let sharedDatabase = "";
  let ownDatabase = "";

  const live = () => ({ CLICKHOUSE_URL: sharedUrl, [`CLICKHOUSE_URL__dedicated__${ORG}`]: ownUrl });
  const retired = () => ({
    CLICKHOUSE_URL: sharedUrl,
    [`CLICKHOUSE_RETIRED_URL__dedicated__${ORG}`]: ownUrl,
  });

  const run = (environment: Record<string, string>, args: string[]) =>
    clickhouseCopyOrganization({
      input: {
        environment,
        connections: { database: { client: guarded!.client as PrismaClient } },
      },
      args: [
        "--org",
        ORG,
        "--label",
        "dedicated",
        "--min-free-disk-percent=1",
        "--max-server-memory-percent=0",
        ...args,
      ],
      direction: "back",
    });

  const insertSummary = ({
    database,
    tenant,
    trace,
  }: {
    database: string;
    tenant: string;
    trace: string;
  }) =>
    admin!.command({
      query: `INSERT INTO ${database}.trace_summaries (TenantId, TraceId, OccurredAt, CreatedAt, UpdatedAt) SELECT '${tenant}', '${trace}', now64(3), now64(3), now64(3)`,
    });

  const tracesOnShared = async (tenant: string) => {
    const result = await admin!.query({
      query: `SELECT TraceId FROM ${sharedDatabase}.trace_summaries FINAL WHERE TenantId = {tenant:String} ORDER BY TraceId`,
      query_params: { tenant },
      format: "JSONEachRow",
    });
    return (await result.json<{ TraceId: string }>()).map((row) => row.TraceId);
  };

  const recordedLabel = async () =>
    (
      await prisma.organization.findUnique({
        where: { id: ORG },
        select: { privateClickHouseLabel: true },
      })
    )?.privateClickHouseLabel ?? null;

  beforeAll(async () => {
    const logger = createTestLogger().logger;
    const config = PrismaConfigService.create().resolve({
      databaseUrl: DB_URL ?? "",
      log: ["error"],
    });
    fixtures = PrismaConnectionService.create({ guard: new AllowTestQueries(), logger }).connect(
      config,
    );
    guarded = PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger,
    }).connect(config);
    prisma = fixtures.client as PrismaClient;

    for (const [organization, project, label] of [
      [ORG, PROJECT, "dedicated"],
      [OTHER_ORG, OTHER_PROJECT, null],
    ] as const) {
      await prisma.organization.create({
        data: {
          id: organization,
          name: organization,
          slug: `--${organization}`,
          privateClickHouseLabel: label,
        },
      });
      const team = `team_${project}`;
      await prisma.team.create({
        data: { id: team, name: team, slug: `--${team}`, organizationId: organization },
      });
      await prisma.project.create({
        data: {
          id: project,
          name: project,
          slug: `--${project}`,
          apiKey: `key-${project}`,
          teamId: team,
          language: "python",
          framework: "other",
        },
      });
    }

    // One server: shared reads ACME's database by remote() on its own native port.
    const [shared, own] = await startMigratedTestClickHouses({
      suite: "copy-organization-back-task",
      names: [`shared_${RUN}`, `own_${RUN}`],
      environment: process.env,
    });
    if (!shared || !own) throw new Error("No migrated test databases");
    sharedUrl = shared.url;
    sharedDatabase = shared.database;
    ownUrl = own.url;
    ownDatabase = own.database;
    const server = new URL(shared.url);
    server.pathname = "/";
    admin = createClient({ url: server.toString() });

    // Shared: Globex's trace, and the trace ACME left there when it moved, deleted on its server.
    await insertSummary({ database: sharedDatabase, tenant: OTHER_PROJECT, trace: "globex-1" });
    await insertSummary({ database: sharedDatabase, tenant: PROJECT, trace: "acme-gone" });
    await insertSummary({ database: ownDatabase, tenant: PROJECT, trace: "acme-1" });
    await insertSummary({ database: ownDatabase, tenant: PROJECT, trace: "acme-2" });
  }, 180_000);

  afterAll(async () => {
    if (fixtures !== undefined) {
      await prisma.project.deleteMany({ where: { id: { in: [PROJECT, OTHER_PROJECT] } } });
      await prisma.team.deleteMany({ where: { organizationId: { in: [ORG, OTHER_ORG] } } });
      await prisma.organization.deleteMany({ where: { id: { in: [ORG, OTHER_ORG] } } });
      await fixtures.closeOnce();
    }
    await guarded?.closeOnce();
    if (admin !== undefined) {
      for (const database of [sharedDatabase, ownDatabase]) {
        if (database !== "")
          await admin.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` });
      }
      await admin.close();
    }
  }, 60_000);

  describe("when the live route still routes the organization", () => {
    /** @scenario "A copy back refuses the organization's old rows on shared unless told to replace them" */
    it("plans the copy back as a dry run, refusing the old rows on shared, and writes nothing", async () => {
      const report = await run(live(), []);

      expect(report.dryRun).toBe(true);
      expect(report.tables.find((table) => table.plan.table === "trace_summaries")).toMatchObject({
        verdict: "refused",
        sourceRows: 2,
        targetRowsBefore: 1,
      });
      expect(await tracesOnShared(PROJECT)).toEqual(["acme-gone"]);
    });

    /** @scenario "A full copy back with --replace-existing leaves shared holding exactly the organization's server's rows" */
    it("replaces the organization's rows on shared and keeps its recorded label", async () => {
      const report = await run(live(), ["--dry-run=false", "--replace-existing"]);

      expect(report.refusals).toEqual([]);
      expect(report.tables.find((table) => table.plan.table === "trace_summaries")).toMatchObject({
        verdict: "match",
        targetRowsAfter: 2,
      });
      expect(await tracesOnShared(PROJECT)).toEqual(["acme-1", "acme-2"]);
      expect(await tracesOnShared(OTHER_PROJECT)).toEqual(["globex-1"]);
      expect(await recordedLabel()).toBe("dedicated");
    }, 280_000);

    /** @scenario "A delta copy back before the flip takes new rows and replaces the rollups on shared" */
    it("takes the rows written since in a delta", async () => {
      const since = new Date(Date.now() - 60 * 1000).toISOString();
      await insertSummary({ database: ownDatabase, tenant: PROJECT, trace: "acme-3" });

      const report = await run(live(), ["--dry-run=false", `--since=${since}`]);

      expect(report.refusals).toEqual([]);
      expect(await tracesOnShared(PROJECT)).toEqual(["acme-1", "acme-2", "acme-3"]);
    }, 280_000);
  });

  describe("when the live route is renamed to the retired one", () => {
    /** @scenario "The flip back releases the recorded label so shared serves the organization" */
    it("refuses to release a label other than the one copied back", async () => {
      await prisma.organization.update({
        where: { id: ORG },
        data: { privateClickHouseLabel: "elsewhere" },
      });
      try {
        const error = await run(retired(), ["--dry-run=false"]).catch((caught: unknown) => caught);

        expect(error).toMatchObject({ code: "recorded_label_mismatch" });
        expect(await recordedLabel()).toBe("elsewhere");
      } finally {
        await prisma.organization.update({
          where: { id: ORG },
          data: { privateClickHouseLabel: "dedicated" },
        });
      }
    });

    /** @scenario "The flip back releases the recorded label so shared serves the organization" */
    it("keeps the label in a dry run, then releases it and catches shared up", async () => {
      const since = new Date(Date.now() - 60 * 1000).toISOString();
      await insertSummary({ database: ownDatabase, tenant: PROJECT, trace: "acme-late" });

      await run(retired(), [`--since=${since}`]);
      const labelAfterDryRun = await recordedLabel();
      const report = await run(retired(), ["--dry-run=false", `--since=${since}`]);

      expect(labelAfterDryRun).toBe("dedicated");
      expect(report.refusals).toEqual([]);
      expect(await recordedLabel()).toBeNull();
      expect(await tracesOnShared(PROJECT)).toEqual(["acme-1", "acme-2", "acme-3", "acme-late"]);
      expect(await tracesOnShared(OTHER_PROJECT)).toEqual(["globex-1"]);
    }, 280_000);
  });
});
