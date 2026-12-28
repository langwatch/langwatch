/**
 * What the task passes to a move: the upgrade lease and the LangWatchQL keys, over a real Postgres
 * and a real ClickHouse. Requires LANGWATCH_TEST_DATABASE_URL and
 * LANGWATCH_TEST_CLICKHOUSE_URL. Spec: specs/private-dataplane/clickhouse-live-switch.feature
 * @vitest-environment node
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { ClickHouseOrganizationCopy } from "@langwatch/clickhouse-migrations";
import {
  A_TABLE_OF_EACH_KIND,
  startMigratedTestClickHouses,
} from "@langwatch/clickhouse-migrations/testing";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { OrganizationMoveLedger } from "@langwatch/process-stores/organization-move-ledger";
import { createTestLogger } from "@langwatch/test-harness";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clickhouseMoveOrganization } from "../clickhouse-move-organization.ts";
import type { StagedLwql } from "../lwql-provision.ts";
import type { LeasedRun } from "../migration-lock.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const CH_URL = process.env.LANGWATCH_TEST_CLICKHOUSE_URL;
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const ORG = `organization_lease${RUN}`;
const LABEL = `lease${RUN}`;

const tracesOn = async (client: ClickHouseClient): Promise<unknown[]> => {
  const found = await client.query({
    query: "SELECT TraceId AS trace FROM trace_summaries",
    format: "JSONEachRow",
  });
  return found.json();
};

describe.skipIf(!DB_URL || !CH_URL)("given an organization on the shared server", () => {
  const { client, pool } = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createTestLogger().logger,
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  let shared: ClickHouseClient;
  let staged: ClickHouseClient;
  let environment: Record<string, string>;
  let drop: () => Promise<void>;
  /** What the task printed. */
  const said: string[] = [];

  const ledger = OrganizationMoveLedger.create({
    prisma: client,
    organizationId: ORG,
    label: LABEL,
    rosterTable: '"unused"',
  });

  /** Without LangWatchQL unless a test brings its own. */
  const move = ({
    signal,
    isBack = false,
    openLwql = async () => undefined,
  }: {
    signal: AbortSignal;
    isBack?: boolean;
    openLwql?: () => Promise<StagedLwql | undefined>;
  }) =>
    clickhouseMoveOrganization({
      openLwql,
      input: {
        environment,
        connections: {
          database: { client, sql: pool, hold: (run: LeasedRun) => run({ signal }) },
        },
      },
      // The free disk of the machine that runs the test is not under test.
      args: [
        "--org",
        ORG,
        "--label",
        LABEL,
        "--dry-run=false",
        ...(isBack ? ["--to=shared"] : []),
        "--min-free-disk-percent=1",
        "--max-server-memory-percent=0",
      ],
      timing: { watchLateMs: 0 },
    });

  beforeEach(async () => {
    said.length = 0;
    vi.spyOn(process.stdout, "write").mockImplementation((line) => said.push(String(line)) > 0);
    const [from, to] = await startMigratedTestClickHouses({
      suite: "move-organization-lease",
      names: [`shared_${RUN}`, `staged_${RUN}`],
      tables: A_TABLE_OF_EACH_KIND,
      environment: process.env,
    });
    if (!from || !to) throw new Error("No migrated test databases");
    [shared, staged] = [createClient({ url: from.url }), createClient({ url: to.url })];
    const port = await shared.query({
      query: "SELECT getServerPort('tcp_port') AS port",
      format: "JSONEachRow",
    });
    const [native] = await port.json<{ port: number }>();
    environment = {
      CLICKHOUSE_URL: from.url,
      [`CLICKHOUSE_STAGED_URL__${LABEL}__${ORG}`]: to.url,
      CLICKHOUSE_COPY_SOURCE_ADDRESS: `127.0.0.1:${native?.port}`,
    };
    drop = async () => {
      const admin = createClient({ url: new URL("/", from.url).toString() });
      for (const { database } of [from, to]) {
        await admin.command({ query: `DROP DATABASE ${database} SYNC` });
      }
      await Promise.all([admin.close(), shared.close(), staged.close()]);
    };
    await client.organization.create({ data: { id: ORG, name: "ACME", slug: ORG } });
    await shared.command({
      query: `INSERT INTO trace_summaries (TenantId, TraceId, OccurredAt, CreatedAt, UpdatedAt)
        SELECT '${ORG}', 't1', at, at, at FROM (SELECT now64(3) - toIntervalHour(2) AS at)`,
    });
  }, 240_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    await drop();
    await client.clickHouseServerMove.deleteMany({ where: { organizationId: ORG } });
    await client.organization.delete({ where: { id: ORG } });
  });

  afterAll(async () => {
    await client.$disconnect();
  });

  /** @scenario "A full copy ends when its move loses the upgrade lease" */
  it("copies nothing more once the lease is lost, and switches nothing", async () => {
    const lease = new AbortController();
    const create = ClickHouseOrganizationCopy.create.bind(ClickHouseOrganizationCopy);
    const copies = vi.spyOn(ClickHouseOrganizationCopy, "create").mockImplementation((options) => {
      lease.abort(new Error("another run took it"));
      return create(options);
    });

    const moving = move({ signal: lease.signal });

    await expect(moving).rejects.toMatchObject({ code: "organization_move_stopped" });
    expect(copies).toHaveBeenCalledOnce();
    expect(await tracesOn(shared)).toHaveLength(1);
    expect(await tracesOn(staged)).toEqual([]);
    expect(await ledger.read()).toMatchObject({ copiedSince: null, recordedLabel: null });
  }, 240_000);

  /** Cuts the evaluations of a server by another date than its migrations do. */
  const cutOtherwise = async (client: ClickHouseClient) => {
    const found = await client.query({
      query: `SELECT create_table_query AS statement FROM system.tables
        WHERE database = currentDatabase() AND name = 'evaluation_runs'`,
      format: "JSONEachRow",
    });
    const [live] = await found.json<{ statement: string }>();
    const columns = live?.statement.slice(live.statement.indexOf("(")) ?? "";
    const definition = columns.replace(/PARTITION BY \w+\(\w+\)/, "PARTITION BY toYear(UpdatedAt)");
    await client.command({ query: `CREATE TABLE changed ${definition}` });
    await client.command({ query: "EXCHANGE TABLES evaluation_runs AND changed" });
    await client.command({ query: "DROP TABLE changed SYNC" });
  };

  const partitionsOf = async (client: ClickHouseClient): Promise<unknown> => {
    const found = await client.query({
      query: `SELECT partition_key AS key FROM system.tables
        WHERE database = currentDatabase() AND name = 'evaluation_runs'`,
      format: "JSONEachRow",
    });
    return found.json();
  };

  /** @scenario "An empty table of the new server gets the shape of the old server's" */
  it("makes the staged server's tables like the shared server's before LangWatchQL", async () => {
    await cutOtherwise(shared);
    const atProvision: unknown[] = [];
    const lwql: StagedLwql = {
      provision: async () => void atProvision.push(await partitionsOf(staged)),
      fillProjectKeys: async () => 0,
    };

    await move({ signal: new AbortController().signal, openLwql: async () => lwql });

    expect(atProvision).toEqual([[{ key: "toYear(UpdatedAt)" }]]);
    expect(await tracesOn(staged)).toHaveLength(1);
  }, 240_000);

  /** @scenario "A move back never changes the tables of the shared server" */
  it("refuses to go back to a server that cuts a table otherwise", async () => {
    await move({ signal: new AbortController().signal });
    await cutOtherwise(shared);

    const back = move({ signal: new AbortController().signal, isBack: true });

    await expect(back).rejects.toMatchObject({ code: "move_tables_differ" });
    expect(await partitionsOf(shared)).toEqual([{ key: "toYear(UpdatedAt)" }]);
    expect(await ledger.read()).toMatchObject({ recordedLabel: LABEL, phase: "open" });
  }, 240_000);

  /** @scenario "A project made just before the switch has its LangWatchQL key soon after it" */
  it("writes the LangWatchQL keys before the hold and again after the switch", async () => {
    const servedAtFill: (string | null)[] = [];
    const lwql: StagedLwql = {
      provision: async () => undefined,
      fillProjectKeys: async () => {
        servedAtFill.push((await ledger.read()).recordedLabel);
        return 0;
      },
    };

    await move({ signal: new AbortController().signal, openLwql: async () => lwql });

    expect(await tracesOn(staged)).toHaveLength(1);
    // Once with the access model, once before the hold and once after the switch.
    expect(servedAtFill).toEqual([null, null, LABEL]);
    expect(said.join("")).not.toContain("waits for the app to write the keys");
  }, 240_000);

  /** @scenario "A move whose LangWatchQL keys could not be written says so at its end" */
  it("ends with the keys that are still missing, and switches all the same", async () => {
    const lwql: StagedLwql = {
      provision: async () => undefined,
      fillProjectKeys: async () => {
        if ((await ledger.read()).recordedLabel !== null) throw new Error("no answer");
        return 0;
      },
    };

    await move({ signal: new AbortController().signal, openLwql: async () => lwql });

    expect(await ledger.read()).toMatchObject({ recordedLabel: LABEL });
    expect(said.join("")).toContain("LangWatchQL still waits for the app to write the keys");
  }, 240_000);
});
