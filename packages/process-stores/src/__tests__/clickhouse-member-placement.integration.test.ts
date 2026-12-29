/** @vitest-environment node */

/**
 * Two organizations in one placement's database, through the client an app process builds, on a
 * real ClickHouse and with their rows in a real Postgres. Requires LANGWATCH_TEST_DATABASE_URL.
 * Spec: specs/private-dataplane/clickhouse-placement.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildClickHouse } from "../clickhouse-member.ts";
import { cachedTenantDirectory, prismaTenantDirectory } from "../tenant-directory.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const enabled =
  Boolean(DB_URL) && Boolean(process.env.LANGWATCH_TEST_CLICKHOUSE_URL ?? process.env.CI);

const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const PLACEMENT = "placement_free1";
const ALL = ["acme", "globex", "shared"] as const;
type Name = (typeof ALL)[number];

const organizationOf = (name: Name) => `org-place-${name}-${RUN}`;
const projectOf = (name: Name) => `project-place-${name}-${RUN}`;
/** A second project of acme's. */
const SECOND_PROJECT = `project-place-acme-second-${RUN}`;

const NOTES =
  "notes (TenantId String, OrganizationId String, Id String) " +
  "ENGINE = MergeTree ORDER BY (TenantId, Id)";

describe.skipIf(!enabled)("given two organizations on one placement and one on shared", () => {
  let member: ReturnType<typeof buildClickHouse>;
  let shared: ClickHouseClient;
  let placement: ClickHouseClient;
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:process-stores:test:placement"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client as PrismaClient;

  /** Who has rows in one database, asked around the application's client. */
  async function tenantsIn(database: ClickHouseClient): Promise<string[]> {
    const result = await database.query({
      query: "SELECT DISTINCT TenantId FROM notes ORDER BY TenantId",
      format: "JSONEachRow",
    });
    return (await result.json<{ TenantId: string }>()).map(({ TenantId }) => TenantId);
  }

  const write = ({ tenantId, name, id }: { tenantId: string; name: Name; id: string }) =>
    member.value.insert({
      tenantId,
      table: "notes",
      rows: [{ TenantId: tenantId, OrganizationId: organizationOf(name), Id: id }],
    });

  const idsOf = async (tenantId: string) => {
    const { rows } = await member.value.query<{ Id: string }>({
      tenantId,
      table: "notes",
      sql: "SELECT Id FROM notes WHERE TenantId = {tenantId:String} ORDER BY Id",
      params: { tenantId },
    });
    return rows.map(({ Id }) => Id);
  };

  /** One read over a declared set of projects. */
  const idsOfSet = async (tenantIds: readonly string[]) => {
    const { rows } = await member.value.query<{ Id: string }>({
      tenantId: tenantIds[0] ?? "",
      tenantIds,
      table: "notes",
      sql: "SELECT Id FROM notes WHERE TenantId IN ({tenantIds:Array(String)}) ORDER BY Id",
      params: { tenantIds: [...tenantIds] },
    });
    return rows.map(({ Id }) => Id);
  };

  beforeAll(async () => {
    for (const name of ALL) {
      const organizationId = organizationOf(name);
      await prisma.organization.create({
        data: {
          id: organizationId,
          name: "ACME",
          slug: organizationId,
          ...(name === "shared" ? {} : { privateClickHouseLabel: PLACEMENT }),
        },
      });
      const teamId = `team-${organizationId}`;
      await prisma.team.create({
        data: { id: teamId, name: "Team", slug: teamId, organizationId },
      });
      const projectIds = name === "acme" ? [projectOf(name), SECOND_PROJECT] : [projectOf(name)];
      for (const id of projectIds) {
        await prisma.project.create({
          data: {
            id,
            name: "Project",
            slug: id,
            apiKey: `key-${id}`,
            teamId,
            language: "other",
            framework: "other",
          },
        });
      }
    }

    const [sharedEndpoint, placementEndpoint] = await startTestClickHouseEndpoints({
      suite: "placement-isolation",
      names: ["shared", "placement"],
      environment: process.env,
    });
    if (!sharedEndpoint || !placementEndpoint) throw new Error("Two test databases are needed");
    shared = createClient({ url: sharedEndpoint.url });
    placement = createClient({ url: placementEndpoint.url });
    for (const database of [shared, placement]) {
      await database.command({ query: `CREATE OR REPLACE TABLE ${NOTES}` });
    }
    member = buildClickHouse({
      config: {
        url: sharedEndpoint.url,
        privateRoutes: [{ organizationId: PLACEMENT, label: "free1", url: placementEndpoint.url }],
      },
      directory: cachedTenantDirectory(prismaTenantDirectory(prisma)),
      role: "api",
    });
    for (const name of ALL) await write({ tenantId: projectOf(name), name, id: name });
    await write({ tenantId: SECOND_PROJECT, name: "acme", id: "acme-second" });
  }, 120_000);

  afterAll(async () => {
    await member?.close?.();
    for (const database of [shared, placement]) {
      await database?.command({ query: "DROP TABLE notes SYNC" });
      await database?.close();
    }
    const organizationId = { in: ALL.map(organizationOf) };
    await prisma.project.deleteMany({
      where: { id: { in: [...ALL.map(projectOf), SECOND_PROJECT] } },
    });
    await prisma.team.deleteMany({ where: { organizationId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await connection.closeOnce();
  }, 60_000);

  /** @scenario "Two organizations on one placement each read only their own rows" */
  it("answers each organization its own rows, from the one database that holds them", async () => {
    expect(await idsOf(projectOf("acme"))).toEqual(["acme"]);
    expect(await idsOf(projectOf("globex"))).toEqual(["globex"]);
    expect(await idsOf(projectOf("shared"))).toEqual(["shared"]);

    expect(await tenantsIn(placement)).toEqual(
      [projectOf("acme"), SECOND_PROJECT, projectOf("globex")].toSorted(),
    );
    expect(await tenantsIn(shared)).toEqual([projectOf("shared")]);
  });

  /** @scenario "Two organizations on one placement each read only their own rows" */
  it("answers a read over one organization with that organization's rows only", async () => {
    for (const name of ["acme", "globex"] as const) {
      const { rows } = await member.value.query<{ OrganizationId: string; notes: string }>({
        tenantId: "",
        organizationId: organizationOf(name),
        table: "notes",
        sql:
          "SELECT OrganizationId, toString(count()) AS notes FROM notes " +
          "WHERE OrganizationId = {organizationId:String} GROUP BY OrganizationId",
        params: { organizationId: organizationOf(name) },
        // Read by its organization, as the billing meter does: that is the filter tested here.
        SKIP_TENANT_CHECK: true,
      });

      expect(rows).toEqual([
        { OrganizationId: organizationOf(name), notes: name === "acme" ? "2" : "1" },
      ]);
    }
  });

  it("refuses a read that does not name its tenant", async () => {
    await expect(
      member.value.query({
        tenantId: projectOf("acme"),
        table: "notes",
        sql: "SELECT Id FROM notes",
      }),
    ).rejects.toMatchObject({ name: "TenantScopeError" });
  });

  /** @scenario "A read over projects of two organizations of a placement is refused" */
  it("refuses a tenant set over both organizations and answers one over acme's projects", async () => {
    await expect(idsOfSet([projectOf("acme"), projectOf("globex")])).rejects.toMatchObject({
      violation: { kind: "tenant-set-spans-organizations" },
    });
    await expect(
      member.value.routeOfTenantSet({ tenantIds: [projectOf("acme"), projectOf("globex")] }),
    ).rejects.toMatchObject({ violation: { kind: "tenant-set-spans-organizations" } });

    expect(await idsOfSet([projectOf("acme"), SECOND_PROJECT])).toEqual(["acme", "acme-second"]);
  });

  /** @scenario "A write or a delete for one organization of a placement leaves the other alone" */
  it("refuses a row of the other organization and deletes only the named one's", async () => {
    await expect(
      member.value.insert({
        tenantId: SECOND_PROJECT,
        table: "notes",
        rows: [
          { TenantId: projectOf("globex"), OrganizationId: organizationOf("globex"), Id: "stolen" },
        ],
      }),
    ).rejects.toMatchObject({ violation: { kind: "row-tenant-mismatch" } });

    await member.value.command({
      tenantId: SECOND_PROJECT,
      sql: "ALTER TABLE notes DELETE WHERE TenantId = {tenantId:String} SETTINGS mutations_sync = 2",
      params: { tenantId: SECOND_PROJECT },
    });

    expect(await idsOf(SECOND_PROJECT)).toEqual([]);
    expect(await idsOf(projectOf("acme"))).toEqual(["acme"]);
    expect(await idsOf(projectOf("globex"))).toEqual(["globex"]);
  });
});
