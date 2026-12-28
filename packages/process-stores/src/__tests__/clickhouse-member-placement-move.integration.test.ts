/** @vitest-environment node */

/**
 * An app process writes for an organization whose group moves to a placement and back, on a real
 * ClickHouse. Two of its databases play the two servers; the record of the move is kept here.
 * Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import type { OrganizationMoveState } from "@langwatch/clickhouse-client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildClickHouse } from "../clickhouse-member.ts";
import { cachedTenantDirectory } from "../tenant-directory.ts";

const enabled = Boolean(process.env.LANGWATCH_TEST_CLICKHOUSE_URL ?? process.env.CI);
const PLACEMENT = "placement_free1";
const HELD_FOR_MS = 1_500;

describe.skipIf(!enabled)("given a process that serves a group that moves", () => {
  let admin: ClickHouseClient;
  let databases: { shared: string; placement: string; move: string };
  let recorded: OrganizationMoveState;
  /** The label Postgres has of `org_acme`. */
  let label: string | null;
  let member: ReturnType<typeof buildClickHouse>;

  const run = (query: string) => admin.command({ query });
  const write = ({ tenant, id }: { tenant: string; id: string }) =>
    member.value.insert({
      tenantId: tenant,
      table: "notes",
      rows: [{ TenantId: tenant, Id: id }],
    });
  const idsIn = async (database: string) => {
    const found = await admin.query({
      query: `SELECT concat(TenantId, ' ', Id) AS note FROM ${database}.notes ORDER BY note`,
      format: "JSONEachRow",
    });
    return (await found.json<{ note: string }>()).map(({ note }) => note);
  };
  const record = (changes: Partial<OrganizationMoveState>) => {
    recorded = { ...recorded, number: recorded.number + 1, ...changes };
  };

  /** Holds the group with a write of both under way, switches it, and says who waited. */
  const switchTo = async ({ to, id }: { to: string | null; id: string }) => {
    record({ phase: "held", writeDatabase: databases.move });
    // The process reads the record each second, and faster while a move is prepared.
    await new Promise((resolve) => setTimeout(resolve, HELD_FOR_MS));
    let isStored = false;
    const waiting = write({ tenant: "project_acme", id }).then(() => (isStored = true));
    await write({ tenant: "project_globex", id });
    const wasStoredInTheHold = isStored;
    label = to;
    record({ phase: "open", writeDatabase: null });
    await waiting;
    return wasStoredInTheHold;
  };

  beforeEach(async () => {
    const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const [endpoint] = await startTestClickHouseEndpoints({
      suite: "placement-move-writes",
      names: [`shared_${suffix}`],
      environment: process.env,
    });
    if (!endpoint) throw new Error("No test database");
    const server = new URL(endpoint.url);
    server.pathname = "/";
    admin = createClient({ url: server.toString() });
    databases = {
      shared: endpoint.database,
      placement: `${endpoint.database}_free1`,
      move: `langwatch_move_${suffix}_1`,
    };
    for (const name of [databases.placement, databases.move]) await run(`CREATE DATABASE ${name}`);
    for (const name of [databases.shared, databases.placement]) {
      await run(
        `CREATE TABLE ${name}.notes (TenantId String, Id String) ENGINE = MergeTree ORDER BY (TenantId, Id)`,
      );
    }
    await admin.command({
      query: `CREATE TABLE ${databases.move}.notes ENGINE = Alias('${databases.shared}', 'notes')`,
      clickhouse_settings: { allow_experimental_alias_table_engine: 1 },
    });
    label = null;
    recorded = {
      organizationId: PLACEMENT,
      members: ["org_acme"],
      number: 1,
      phase: "open",
      writeDatabase: databases.move,
      writeRole: null,
      returnRole: null,
      recordedLabel: null,
    };
    server.pathname = `/${databases.placement}`;
    member = buildClickHouse({
      config: {
        url: endpoint.url,
        privateRoutes: [{ organizationId: PLACEMENT, label: "free1", url: server.toString() }],
      },
      directory: cachedTenantDirectory({
        organizationForTenant: async (tenantId) =>
          tenantId === "project_acme" ? "org_acme" : "org_globex",
        recordedPrivateDataplaneOf: async (organizationId) => ({
          clickhouseLabel: organizationId === "org_acme" ? label : null,
          s3Label: null,
        }),
      }),
      role: "api",
      moveRecords: { read: async () => [recorded], report: async () => undefined },
    });
    await member.answer?.();
  }, 60_000);

  afterEach(async () => {
    await member.close?.();
    for (const name of Object.values(databases)) await run(`DROP DATABASE IF EXISTS ${name} SYNC`);
    await admin.close();
  });

  /** @scenario "A process follows a group to the placement and back without a restart" */
  it("stores each write once, on the server that serves its organization then", async () => {
    await write({ tenant: "project_acme", id: "1" });
    await write({ tenant: "project_globex", id: "1" });
    const early = await switchTo({ to: PLACEMENT, id: "2" });
    await write({ tenant: "project_acme", id: "3" });
    const earlyOnTheWayBack = await switchTo({ to: null, id: "4" });
    await write({ tenant: "project_acme", id: "5" });

    expect([early, earlyOnTheWayBack]).toEqual([false, false]);
    expect(await idsIn(databases.placement)).toEqual(["project_acme 2", "project_acme 3"]);
    expect(await idsIn(databases.shared)).toEqual([
      "project_acme 1",
      "project_acme 4",
      "project_acme 5",
      "project_globex 1",
      "project_globex 2",
      "project_globex 4",
    ]);
  }, 60_000);
});
