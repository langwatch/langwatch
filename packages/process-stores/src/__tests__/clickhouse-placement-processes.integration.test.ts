/** @vitest-environment node */

/**
 * An api and a worker opened from the variables an installation with one placement sets, on a real
 * Postgres and a real ClickHouse. Requires LANGWATCH_TEST_DATABASE_URL.
 * Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { startTestDatabase } from "@langwatch/clickhouse-client/testing";
import { parseProcessConfig } from "@langwatch/config";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
  skipTenantCheck,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";

import { storesOwner } from "../config-owner.ts";
import { openStores } from "../open-stores.ts";
import { servingProcessId } from "../organization-move-watch.ts";
import { PipelineParticipation } from "../pipeline-selection.ts";
import { PlacementMoveLedger } from "../placement-move-ledger.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL ?? "";
const isEnabled = Boolean(DB_URL && (process.env.LANGWATCH_TEST_CLICKHOUSE_URL ?? process.env.CI));
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const PLACEMENT = `placement_s${RUN}`;
const ORGANIZATION = `org-served-${RUN}`;
const GONE_AFTER_MS = 20 * 60_000;
const HELD_FOR_MS = 4_000;
const ROLES = ["api", "worker"] as const;

describe.skipIf(!isEnabled)("given an installation whose one extra route is a placement", () => {
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:process-stores:test:placement-processes"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL, log: ["error"] }));
  const prisma = connection.client as PrismaClient;
  const roster = `"served_roster_${RUN}"`;
  // The roster is this run's own table, and the run deletes only the rows it made.
  const unguarded = skipTenantCheck({ SKIP_TENANT_CHECK: true }).sql;
  const execute = (statement: string, ...values: readonly string[]) =>
    prisma.$executeRawUnsafe(`${statement} ${unguarded}`, ...values);
  const ledger = PlacementMoveLedger.forGroup({
    prisma,
    placementId: PLACEMENT,
    members: [ORGANIZATION],
    rosterTable: roster,
  });
  let admin: ClickHouseClient;
  let databases: { shared: string; placement: string; move: string };
  let environment: Record<string, string>;

  /** What a process of this role opens at its start, from its environment alone. */
  const startAs = async (
    role: (typeof ROLES)[number],
    variables: Record<string, string> = environment,
  ) => {
    const { members } = await openStores({
      name: `placement-processes-test-${role}`,
      role,
      config: parseProcessConfig({ owners: [storesOwner], environment: variables }).stores,
      secrets: SecretsResolver.over(
        SecretsChain.start({ environment: variables }).withEnv(),
      ).scopeTo(storesOwner.name, Object.values(storesOwner.secrets)),
      pipelines: PipelineParticipation.producer(),
      production: true,
    });
    onTestFinished(() => members.close());
    const clickhouse = members.read("clickhouse");
    await members.answer?.();
    const store = (id: string) =>
      clickhouse.insert({
        tenantId: ORGANIZATION,
        table: "notes",
        rows: [{ TenantId: ORGANIZATION, Id: id }],
      });
    return { members, store };
  };

  const run = (query: string) => admin.command({ query });
  const idsIn = async (database: string) => {
    const found = await admin.query({
      query: `SELECT Id FROM ${database}.notes ORDER BY Id`,
      format: "JSONEachRow",
    });
    return (await found.json<{ Id: string }>()).map(({ Id }) => Id);
  };

  beforeAll(async () => {
    const endpoint = await startTestDatabase({
      suite: "placement-processes",
      environment: process.env,
    });
    const server = new URL(endpoint.url);
    server.pathname = "/";
    admin = createClient({ url: server.toString() });
    databases = {
      shared: endpoint.database,
      placement: `${endpoint.database}_free1`,
      move: `langwatch_move_${RUN}_1`,
    };
    for (const name of [databases.placement, databases.move]) await run(`CREATE DATABASE ${name}`);
    for (const name of [databases.shared, databases.placement]) {
      await run(
        `CREATE TABLE ${name}.notes (TenantId String, Id String) ENGINE = MergeTree ORDER BY Id`,
      );
    }
    await admin.command({
      query: `CREATE TABLE ${databases.move}.notes ENGINE = Alias('${databases.shared}', 'notes')`,
      clickhouse_settings: { allow_experimental_alias_table_engine: 1 },
    });
    server.pathname = `/${databases.placement}`;
    environment = {
      DATABASE_URL: DB_URL,
      CLICKHOUSE_URL: endpoint.url,
      [`CLICKHOUSE_URL__s${RUN}__${PLACEMENT}`]: server.toString(),
      [`CLICKHOUSE_SERVER_KIND__s${RUN}__${PLACEMENT}`]: "managed",
      STORED_OBJECTS_BACKEND: "file",
      LANGWATCH_LOCAL_STORAGE_PATH: "/tmp/langwatch-placement-processes-test",
    };
    await execute(
      `CREATE TABLE ${roster} ("process_id" TEXT PRIMARY KEY, "role" TEXT NOT NULL,
         "image" TEXT NOT NULL, "heartbeat_at" TIMESTAMP(3) NOT NULL)`,
    );
    for (const role of ROLES) {
      await execute(
        `INSERT INTO ${roster} VALUES ($1, $2, 'new', clock_timestamp() AT TIME ZONE 'UTC')`,
        servingProcessId({ role }),
        role,
      );
    }
    await prisma.organization.create({
      data: { id: ORGANIZATION, name: "ACME", slug: ORGANIZATION },
    });
    await prisma.clickHousePlacementDecision.create({
      data: { organizationId: ORGANIZATION, decision: "approved", reason: "a test" },
    });
  }, 180_000);

  afterAll(async () => {
    for (const name of Object.values(databases)) await run(`DROP DATABASE IF EXISTS ${name} SYNC`);
    await admin.close();
    const mine = { organizationId: { in: [ORGANIZATION, PLACEMENT] } };
    await execute(`DROP TABLE IF EXISTS ${roster}`);
    await prisma.clickHouseServerMoveReport.deleteMany({ where: mine });
    await prisma.clickHouseServerMove.deleteMany({ where: mine });
    await prisma.clickHousePlacementDecision.deleteMany({ where: mine });
    await prisma.organization.deleteMany({ where: { id: ORGANIZATION } });
    await connection.closeOnce();
  });

  /** @scenario "A group's hold ends without its driver and without the placement" */
  it("has both processes store on the shared server once a hold ran out", async () => {
    const away = {
      ...environment,
      [`CLICKHOUSE_URL__s${RUN}__${PLACEMENT}`]: "http://127.0.0.1:1/langwatch",
    };
    const [api, worker] = [await startAs("api", away), await startAs("worker", away)];
    const way = { writeDatabase: "langwatch_move_gone", writeRole: null, returnRole: null };
    const prepared = await ledger.prepare({ from: await ledger.read(), direction: "out", way });
    await vi.waitFor(
      async () => {
        const asked = { number: prepared, goneAfterMs: GONE_AFTER_MS };
        const states = (await ledger.followers(asked)).map(({ state }) => state);
        expect(states).toEqual(["follows", "follows"]);
      },
      { timeout: 10_000, interval: 200 },
    );
    await ledger.hold({ number: prepared, forMs: HELD_FOR_MS });
    const waiting = Promise.all([
      api.store("api 0"),
      vi.waitFor(() => worker.store("worker 0"), { timeout: 20_000, interval: 200 }),
    ]);
    await new Promise((resolve) => setTimeout(resolve, HELD_FOR_MS / 2));
    const storedInTheHold = await idsIn(databases.shared);
    await waiting;
    const stored = await idsIn(databases.shared);
    await run(`TRUNCATE TABLE ${databases.shared}.notes`);

    expect(storedInTheHold).toEqual([]);
    expect(stored).toEqual(["api 0", "worker 0"]);
    expect(await ledger.read()).toMatchObject({ phase: "open", writeDatabase: null });
  }, 60_000);

  /** @scenario "The api and the worker follow a group with the variables of the placement alone" */
  it("lets the group switch, and has both processes store on the placement then", async () => {
    const [api, worker] = [await startAs("api"), await startAs("worker")];
    await api.store("api 1");
    await worker.store("worker 1");
    const way = { writeDatabase: databases.move, writeRole: null, returnRole: null };
    const prepared = await ledger.prepare({ from: await ledger.read(), direction: "out", way });
    const statesAt = async () => {
      const asked = { number: prepared, goneAfterMs: GONE_AFTER_MS };
      return (await ledger.followers(asked)).map(({ role, state }) => `${role} ${state}`);
    };
    await vi.waitFor(
      async () => expect(await statesAt()).toEqual(["api follows", "worker follows"]),
      { timeout: 10_000, interval: 200 },
    );
    const held = await ledger.hold({ number: prepared, forMs: 10_000 });
    // The driver takes the way through the move away, so a write that missed the hold fails.
    await run(`DROP DATABASE ${databases.move} SYNC`);

    const { notFollowing } = await ledger.flip({
      number: held,
      preparedNumber: prepared,
      label: PLACEMENT,
      goneAfterMs: GONE_AFTER_MS,
    });
    // The worker refuses a write until it read the switch; its queue then tries again.
    await vi.waitFor(() => worker.store("worker 2"), { timeout: 10_000, interval: 200 });
    await api.store("api 2");

    expect(notFollowing).toEqual([]);
    expect(await idsIn(databases.shared)).toEqual(["api 1", "worker 1"]);
    expect(await idsIn(databases.placement)).toEqual(["api 2", "worker 2"]);
  }, 60_000);
});
