/**
 * A Postgres schema of a suite's own with the tables a group's move reads and writes. A group is
 * picked from every organization there is, so the suite cannot share them with others that run.
 */
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaDriverAdapterService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PlacementDecision } from "@langwatch/process-stores/placement-group";
import { createTestLogger } from "@langwatch/test-harness";
import { createLedgerTables } from "@langwatch/upgrade";

const TABLES = [
  "Organization",
  "Team",
  "Project",
  "Subscription",
  "OrganizationLicense",
  "ClickHouseServerMove",
  "ClickHouseServerMoveReport",
  "ClickHousePlacementDecision",
];

interface Decided {
  readonly organizationId: string;
  readonly decision: PlacementDecision;
}

export async function openPlacementPostgres({ url, name }: { url: string; name: string }) {
  const { pool: admin } = PrismaDriverAdapterService.create().create(url);
  await admin.query(`CREATE SCHEMA "${name}"`);
  for (const table of TABLES) {
    await admin.query(`CREATE TABLE "${name}"."${table}" (LIKE "${table}" INCLUDING ALL)`);
  }
  const own = new URL(url);
  own.searchParams.set("schema", name);
  const { client, pool } = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createTestLogger().logger,
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: own.toString(), log: ["error"] }));
  await createLedgerTables({ postgres: pool });
  const decide = async ({ organizationId, decision }: Decided) => {
    await pool.query(
      `INSERT INTO "ClickHousePlacementDecision" ("organizationId", "decision", "reason")
       VALUES ($1, $2, 'a test')`,
      [organizationId, decision],
    );
  };

  return {
    client,
    pool,
    /**
     * Approved organizations of these ids, each with one project of the id it is given. In SQL: a
     * create of the client names enum types in this schema, and they are in the installation's.
     */
    add: async (organizations: Readonly<Record<string, string>>) => {
      for (const [id, projectId] of Object.entries(organizations)) {
        await pool.query(`INSERT INTO "Organization" ("id", "name", "slug") VALUES ($1, 'A', $1)`, [
          id,
        ]);
        await decide({ organizationId: id, decision: "approved" });
        await pool.query(
          `INSERT INTO "Team" ("id", "name", "slug", "organizationId") VALUES ($1, 'A', $1, $1)`,
          [id],
        );
        await pool.query(
          `INSERT INTO "Project" ("id", "name", "slug", "apiKey", "teamId", "language", "framework")
           VALUES ($1, 'A', $1, $1, $2, 'other', 'other')`,
          [projectId, id],
        );
      }
    },
    subscribe: async ({ organizationId, status }: { organizationId: string; status: string }) => {
      await pool.query(
        `INSERT INTO "Subscription" ("id", "organizationId", "plan", "status")
         VALUES ($1, $1, 'GROWTH_SEAT_EUR_MONTHLY', $2)`,
        [organizationId, status],
      );
    },
    hold: (organizationId: string) => decide({ organizationId, decision: "held" }),
    takeOff: async ({ organizationId, decision }: Decided) => {
      await pool.query(
        `DELETE FROM "ClickHousePlacementDecision" WHERE "organizationId" = $1 AND "decision" = $2`,
        [organizationId, decision],
      );
    },
    labels: async () => {
      const found = await client.organization.findMany({
        select: { id: true, privateClickHouseLabel: true },
        orderBy: { id: "asc" },
      });
      return Object.fromEntries(found.map((each) => [each.id, each.privateClickHouseLabel]));
    },
    clear: async () => {
      await pool.query(`TRUNCATE ${TABLES.map((table) => `"${table}"`).join(", ")}`);
    },
    close: async () => {
      await client.$disconnect();
      await pool.end();
      await admin.query(`DROP SCHEMA IF EXISTS "${name}_upgrade_ledger", "${name}" CASCADE`);
      await admin.end();
    },
  };
}

export type PlacementPostgres = Awaited<ReturnType<typeof openPlacementPostgres>>;
