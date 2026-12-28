/**
 * The copy task over a real Postgres and ClickHouse: which tenant ids it copies, and that a dry run
 * leaves the target untouched. Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 * @vitest-environment node
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { startMigratedTestClickHouse } from "@langwatch/clickhouse-migrations/testing";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaConnection,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { ClickHousePasswordFileError } from "@langwatch/process-stores/clickhouse-password-file";
import { createTestLogger } from "@langwatch/test-harness";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { clickhouseCopyOrganization } from "../clickhouse-copy-organization.ts";

/** The suite writes rows across two organizations, so no tenancy scope applies. */
class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const CH_URL = process.env.LANGWATCH_TEST_CLICKHOUSE_URL;
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const ORG = `organization_copytask${RUN}`;
const OTHER_ORG = `organization_copyother${RUN}`;
const PROJECTS = {
  app: `project_copyapp${RUN}`,
  governance: `project_copygov${RUN}`,
  archived: `project_copyold${RUN}`,
  other: `project_copyother${RUN}`,
};

describe.skipIf(!DB_URL || !CH_URL)("clickhouse-copy-organization task", () => {
  let connection: PrismaConnection | undefined;
  let prisma: PrismaClient;
  let admin: ClickHouseClient | undefined;
  let sourceUrl = "";
  let sourceDatabase = "";
  const targetDatabase = `test_copy_task_target_${RUN}`;

  const environmentWith = (extra: Record<string, string> = {}) => {
    const target = new URL(sourceUrl);
    target.pathname = `/${targetDatabase}`;
    return {
      CLICKHOUSE_URL: sourceUrl,
      [`CLICKHOUSE_STAGED_URL__dedicated__${ORG}`]: target.toString(),
      ...extra,
    };
  };

  beforeAll(async () => {
    connection = PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createTestLogger().logger,
    }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
    prisma = connection.client as PrismaClient;

    for (const [organization, teams] of [
      [ORG, [{ team: `team_copyapp${RUN}`, projects: [PROJECTS.app, PROJECTS.archived] }]],
      [ORG, [{ team: `team_copygov${RUN}`, projects: [PROJECTS.governance] }]],
      [OTHER_ORG, [{ team: `team_copyother${RUN}`, projects: [PROJECTS.other] }]],
    ] as const) {
      await prisma.organization.upsert({
        where: { id: organization },
        create: { id: organization, name: organization, slug: `--${organization}` },
        update: {},
      });
      for (const { team, projects } of teams) {
        await prisma.team.create({
          data: { id: team, name: team, slug: `--${team}`, organizationId: organization },
        });
        for (const project of projects) {
          await prisma.project.create({
            data: {
              id: project,
              name: project,
              slug: `--${project}`,
              apiKey: `key-${project}`,
              teamId: team,
              language: "python",
              framework: "other",
              kind: project === PROJECTS.governance ? "governance" : "application",
              archivedAt: project === PROJECTS.archived ? new Date() : null,
            },
          });
        }
      }
    }

    const source = await startMigratedTestClickHouse({
      suite: "copy-organization-task",
      name: `source_${RUN}`,
      environment: process.env,
    });
    sourceUrl = source.url;
    sourceDatabase = source.database;
    const server = new URL(source.url);
    server.pathname = "/";
    admin = createClient({ url: server.toString() });
    for (const tenant of [ORG, ...Object.values(PROJECTS)]) {
      await admin.command({
        query: `INSERT INTO ${sourceDatabase}.trace_summaries (TenantId, TraceId, OccurredAt, CreatedAt, UpdatedAt) SELECT '${tenant}', 'trace-${tenant}', now64(3), now64(3), now64(3)`,
      });
    }
  }, 120_000);

  afterAll(async () => {
    if (connection !== undefined) {
      await prisma.project.deleteMany({ where: { id: { in: Object.values(PROJECTS) } } });
      await prisma.team.deleteMany({ where: { organizationId: { in: [ORG, OTHER_ORG] } } });
      await prisma.organization.deleteMany({ where: { id: { in: [ORG, OTHER_ORG] } } });
      await connection.closeOnce();
    }
    if (admin !== undefined) {
      for (const database of [sourceDatabase, targetDatabase]) {
        if (database !== "")
          await admin.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` });
      }
      await admin.close();
    }
  }, 60_000);

  describe("when it plans the copy of one organization", () => {
    /** @scenario "The copy takes the organization and every project in its teams" */
    it("counts the organization's own rows and every project's in its teams, and no other organization's", async () => {
      const printed = vi.spyOn(process.stdout, "write").mockReturnValue(true);
      const report = await clickhouseCopyOrganization({
        input: { environment: environmentWith(), connections: { database: { client: prisma } } },
        args: ["--org", ORG, "--label", "dedicated", "--max-server-memory-percent=0"],
      });

      expect(report.dryRun).toBe(true);
      // The organization, its application project, its archived project and its governance project.
      expect(report.tables.find((table) => table.plan.table === "trace_summaries")).toMatchObject({
        sourceRows: 4,
        verdict: "planned",
      });
      const note = printed.mock.calls
        .map(([line]) => String(line))
        .find((l) => l.includes("pause"));
      printed.mockRestore();
      expect(note?.split(": ")[1]?.trim().split(", ").toSorted()).toEqual(
        [ORG, PROJECTS.app, PROJECTS.archived, PROJECTS.governance].toSorted(),
      );
    });

    /**
     * @scenario "The task is a dry run unless told otherwise"
     * @scenario "A dry run plans against a server whose database does not exist yet"
     */
    it("leaves the target without a database: a dry run never migrates it", async () => {
      const result = await admin!.query({
        query: "SELECT count() AS n FROM system.databases WHERE name = {database:String}",
        query_params: { database: targetDatabase },
        format: "JSONEachRow",
      });
      const [row] = await result.json<{ n: string }>();

      expect(Number(row?.n)).toBe(0);
    });
  });

  describe("when it copies for real into the empty staged database", () => {
    /** @scenario "Migrations reach a staged server" */
    it("migrates the staged database first, then copies and verifies the organization's rows", async () => {
      const report = await clickhouseCopyOrganization({
        input: { environment: environmentWith(), connections: { database: { client: prisma } } },
        args: [
          "--org",
          ORG,
          "--label",
          "dedicated",
          "--dry-run=false",
          "--min-free-disk-percent=1",
          "--max-server-memory-percent=0",
        ],
      });
      const result = await admin!.query({
        query: `SELECT count() AS n FROM system.tables WHERE database = {database:String} AND name IN ('goose_db_version', 'trace_summaries', 'trace_summaries_id_index')`,
        query_params: { database: targetDatabase },
        format: "JSONEachRow",
      });
      const [row] = await result.json<{ n: string }>();

      expect(report.dryRun).toBe(false);
      expect(Number(row?.n)).toBe(3);
      expect(report.tables.find((table) => table.plan.table === "trace_summaries")).toMatchObject({
        verdict: "match",
        sourceRows: 4,
        targetRowsAfter: 4,
      });
      expect(report.refusals).toEqual([]);
    }, 280_000);
  });

  describe("when CLICKHOUSE_PASSWORD_FILE names an empty file", () => {
    /** @scenario "An empty shared password file is refused" */
    it("refuses before it reads Postgres or ClickHouse", async () => {
      const file = join(mkdtempSync(join(tmpdir(), "copy-task-")), "password");
      writeFileSync(file, "\n");

      const error = await clickhouseCopyOrganization({
        input: {
          environment: environmentWith({ CLICKHOUSE_PASSWORD_FILE: file }),
          connections: { database: { client: prisma } },
        },
        args: ["--org", ORG, "--label", "dedicated"],
      }).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ClickHousePasswordFileError);
    });
  });
});
