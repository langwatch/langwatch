/**
 * An operator who plans or undoes a move while the staged server has no database or is down, over
 * a real Postgres and a real shared ClickHouse. Requires LANGWATCH_TEST_DATABASE_URL and
 * LANGWATCH_TEST_CLICKHOUSE_URL. Spec: specs/private-dataplane/clickhouse-live-switch.feature
 * @vitest-environment node
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { fenceLabelOf } from "@langwatch/clickhouse-migrations";
import { startMigratedTestClickHouse } from "@langwatch/clickhouse-migrations/testing";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaDriverAdapterService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { OrganizationMoveLedger } from "@langwatch/process-stores/organization-move-ledger";
import { createTestLogger } from "@langwatch/test-harness";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clickhouseMoveOrganization } from "../clickhouse-move-organization.ts";
import type { LeasedRun } from "../migration-lock.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const CH_URL = process.env.LANGWATCH_TEST_CLICKHOUSE_URL;
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const ORG = `organization_undo${RUN}`;
const LABEL = `undo${RUN}`;
const WAY = `langwatch_move_${fenceLabelOf({ label: LABEL, organizationId: ORG })}_1`;

describe.skipIf(!DB_URL || !CH_URL)("given a prepared move whose staged server is down", () => {
  const { client } = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createTestLogger().logger,
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const { pool } = PrismaDriverAdapterService.create().create(DB_URL ?? "");
  const ledger = OrganizationMoveLedger.create({
    prisma: client,
    organizationId: ORG,
    label: LABEL,
    rosterTable: '"unused"',
  });
  let admin: ClickHouseClient;
  let said: string[];

  const databasesNamed = async (name: string) => {
    const found = await admin.query({
      query: "SELECT name FROM system.databases WHERE startsWith(name, {name:String})",
      query_params: { name },
      format: "JSONEachRow",
    });
    return found.json();
  };

  beforeEach(async () => {
    said = [];
    vi.spyOn(process.stdout, "write").mockImplementation((line) => said.push(String(line)) > 0);
    admin = createClient({ url: CH_URL });
    await admin.command({ query: `CREATE DATABASE ${WAY}` });
    await client.organization.create({ data: { id: ORG, name: "ACME", slug: ORG } });
    await ledger.prepare({
      from: await ledger.read(),
      direction: "out",
      way: { writeDatabase: WAY, writeRole: null, returnRole: null },
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await admin.command({ query: `DROP DATABASE IF EXISTS ${WAY}` });
    await admin.close();
    await client.clickHouseServerMove.deleteMany({ where: { organizationId: ORG } });
    await client.organization.delete({ where: { id: ORG } });
  });

  afterAll(async () => {
    await client.$disconnect();
    await pool.end();
  });

  const inputWith = ({ staged }: { staged: string }) => {
    const shared = new URL(CH_URL ?? "");
    shared.pathname = "/default";
    return {
      environment: {
        CLICKHOUSE_URL: shared.toString(),
        [`CLICKHOUSE_STAGED_URL__${LABEL}__${ORG}`]: staged,
      },
      connections: {
        database: {
          client,
          sql: pool,
          hold: (run: LeasedRun) => run({ signal: new AbortController().signal }),
        },
      },
    };
  };

  /** @scenario "A dry run of a move plans against a server whose database does not exist yet" */
  it("plans the move of an organization whose new server is empty", async () => {
    const shared = await startMigratedTestClickHouse({
      suite: "move-organization-task",
      name: `shared_${RUN}`,
      environment: process.env,
    });
    const staged = new URL(CH_URL ?? "");
    staged.pathname = `/langwatch_none_${RUN}`;
    const input = inputWith({ staged: staged.toString() });

    await clickhouseMoveOrganization({
      input: { ...input, environment: { ...input.environment, CLICKHOUSE_URL: shared.url } },
      args: ["--org", ORG, "--label", LABEL],
    });
    const created = await databasesNamed(`langwatch_none_${RUN}`);
    // The migrated database can be on another server than the one of LANGWATCH_TEST_CLICKHOUSE_URL.
    const migrated = createClient({ url: shared.url });
    await migrated.command({ query: `DROP DATABASE ${shared.database} SYNC` });
    await migrated.close();

    expect(said.join("")).toMatch(/dry run: nothing was written/);
    expect(created).toEqual([]);
  }, 120_000);

  /** @scenario "A move stops before the copy when LangWatchQL is not ready on the staged server" */
  it("stops before it writes to the staged server when it has no LangWatchQL settings", async () => {
    const before = await ledger.read();
    const staged = new URL(CH_URL ?? "");
    staged.pathname = `/langwatch_none_${RUN}`;

    await expect(
      clickhouseMoveOrganization({
        input: inputWith({ staged: staged.toString() }),
        args: ["--org", ORG, "--label", LABEL, "--dry-run=false", "--max-server-memory-percent=0"],
      }),
    ).rejects.toThrow(/LangWatchQL is not ready on the staged server: .* no LangWatchQL settings/);

    expect(await ledger.read()).toEqual(before);
    expect(await databasesNamed(`langwatch_none_${RUN}`)).toEqual([]);
  }, 60_000);

  /** @scenario "A move stops before the copy when LangWatchQL is not ready on the staged server" */
  it("stops before the copy when the staged server cannot be provisioned", async () => {
    const before = await ledger.read();
    const staged = new URL(CH_URL ?? "");
    staged.pathname = `/langwatch_none_${RUN}`;
    // Staged on the shared server's own origin, which LangWatchQL refuses to provision for one.
    const lwql = { DATABASE_URL: DB_URL, API_KEY_PEPPER: "made-up-pepper" };
    const input = inputWith({ staged: staged.toString() });
    const moving = clickhouseMoveOrganization({
      input: { ...input, environment: { ...input.environment, ...lwql } },
      args: ["--org", ORG, "--label", LABEL, "--dry-run=false", "--max-server-memory-percent=0"],
    });

    await expect(moving).rejects.toThrow(/LangWatchQL is not ready .* provisioning failed/);
    await admin.command({ query: `DROP DATABASE langwatch_none_${RUN} SYNC` });
    expect(await ledger.read()).toEqual(before);
    expect(said.join("")).not.toMatch(/copy/i);
  }, 240_000);

  /** @scenario "A move is undone while the staged server is down" */
  it("opens the organization where it is served, and says what may be left", async () => {
    const input = inputWith({ staged: "http://made:up@127.0.0.1:1/langwatch" });
    // Another organization's route that cannot be read stops the start of a move, never an undo.
    const environment = { ...input.environment, CLICKHOUSE_URL__globex__org_2: "not a url" };
    await clickhouseMoveOrganization({
      input: { ...input, environment },
      args: ["--org", ORG, "--label", LABEL, "--undo"],
    });

    expect(await ledger.read()).toMatchObject({ phase: "open", writeDatabase: null });
    expect(await databasesNamed(`langwatch_move_${LABEL}`)).toEqual([]);
    expect(said.join("")).toMatch(/The staged server may keep leftovers of the move/);
  }, 60_000);
});
