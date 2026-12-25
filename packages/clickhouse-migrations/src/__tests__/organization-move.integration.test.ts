/** @vitest-environment node */

/**
 * One organization moved to its own server and back while the app deletes rows. Two migrated
 * databases on one native server play the two servers; the move's record is kept in memory.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { nowInstant } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ClickHouseOrganizationCopy } from "../organization-copy.ts";
import { OrganizationMoveContents } from "../organization-move.contents.ts";
import { AliasFence } from "../organization-move.fence.ts";
import { OrganizationMoveServer } from "../organization-move.server.ts";
import {
  type MoveDirection,
  type MoveLedger,
  type MoveRecord,
  type MoveStep,
  OrganizationMove,
} from "../organization-move.ts";
import { startMigratedTestClickHouses } from "../testing/migrated-test-clickhouse.ts";

const enabled = Boolean(process.env.LANGWATCH_TEST_CLICKHOUSE_URL ?? process.env.CI);
const ACME = ["org_acme", "project_a"];

/** The move's record, with every process following each change at once. */
class MemoryLedger implements MoveLedger {
  private record: MoveRecord = {
    number: 0,
    phase: "open",
    writeDatabase: null,
    writeRole: null,
    direction: null,
    recordedLabel: null,
    copiedSince: null,
    note: null,
  };

  private change(next: Partial<MoveRecord>): number {
    this.record = { ...this.record, ...next, number: this.record.number + 1 };
    return this.record.number;
  }

  read = async () => this.record;
  now = async () => nowInstant();
  prepare: MoveLedger["prepare"] = async ({ direction, way }) =>
    this.change({ direction, writeDatabase: way.writeDatabase, writeRole: way.writeRole });
  recordCopied: MoveLedger["recordCopied"] = async ({ direction, since }) => {
    this.record = { ...this.record, direction, copiedSince: since };
  };
  hold: MoveLedger["hold"] = async () => this.change({ phase: "held" });
  renew: MoveLedger["renew"] = async () => undefined;
  flip: MoveLedger["flip"] = async ({ label }) => {
    this.change({ phase: "open", writeDatabase: null, recordedLabel: label, copiedSince: null });
    return { heldForMs: 1, notFollowing: [] };
  };
  undo: MoveLedger["undo"] = async ({ note }) => {
    this.change({ phase: "open", writeDatabase: null, writeRole: null, note });
    return true;
  };
  followers: MoveLedger["followers"] = async () => [];
}

describe.skipIf(!enabled)("given an organization whose app deletes rows", () => {
  let shared: ClickHouseClient;
  let own: ClickHouseClient;
  let admin: ClickHouseClient;
  let databases: { shared: string; own: string };
  let ledger: MemoryLedger;
  let access: { address: string; secure: boolean; user: string; password: string };
  let said: string[];

  const add = ({
    into,
    trace,
    tenant = "project_a",
  }: {
    into: ClickHouseClient;
    trace: string;
    tenant?: string;
  }) =>
    into.command({
      query: `INSERT INTO trace_summaries (TenantId, TraceId, OccurredAt, CreatedAt, UpdatedAt) SELECT '${tenant}', '${trace}', at, at, at FROM (SELECT now64(3) - toIntervalHour(2) AS at)`,
    });

  /** A delete as the app sends it, which is a statement on the live table. */
  const remove = ({ from, trace }: { from: ClickHouseClient; trace: string }) =>
    from.command({
      query: `ALTER TABLE trace_summaries DELETE WHERE TenantId = 'project_a' AND TraceId = '${trace}'`,
    });

  async function tracesOn(client: ClickHouseClient): Promise<string[]> {
    const result = await client.query({
      query: "SELECT TraceId AS trace FROM trace_summaries FINAL ORDER BY trace",
      format: "JSONEachRow",
    });
    return (await result.json<{ trace: string }>()).map(({ trace }) => trace);
  }

  async function move({
    direction,
    afterStep,
  }: {
    direction: MoveDirection;
    afterStep?: (step: MoveStep) => Promise<void>;
  }) {
    const servers = {
      shared: await OrganizationMoveServer.open({
        client: shared,
        database: databases.shared,
        cluster: undefined,
      }),
      own: await OrganizationMoveServer.open({
        client: own,
        database: databases.own,
        cluster: undefined,
      }),
    };
    const [source, target] =
      direction === "out" ? [servers.shared, servers.own] : [servers.own, servers.shared];
    return OrganizationMove.create({
      ledger,
      direction,
      label: "acme",
      tenantIds: ACME,
      source,
      target,
      fences: {
        source: AliasFence.create({ server: source, label: "acme" }),
        target: AliasFence.create({ server: target, label: "acme" }),
      },
      contents: await OrganizationMoveContents.open({
        source,
        target,
        tenantIds: ACME,
        settings: {},
        tablesAtOnce: 8,
      }),
      copyOf: ({ kind, window, only, replaced }) =>
        ClickHouseOrganizationCopy.create({
          source: source.client,
          target: target.client,
          sourceDatabase: source.database,
          targetDatabase: target.database,
          access,
          tenantIds: ACME,
          window,
          targetTakesWrites: kind === "last",
          replaceExisting: kind === "full",
          targetMigrated: true,
          tablesAtOnce: 8,
          ...(only === undefined ? {} : { only }),
          ...(replaced === undefined ? {} : { replaced }),
        }),
      say: (line) => void said.push(line),
      timing: { watchLateMs: 0 },
      ...(afterStep === undefined ? {} : { afterStep }),
    }).run();
  }

  beforeEach(async () => {
    const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const [sharedEndpoint, ownEndpoint] = await startMigratedTestClickHouses({
      suite: "organization-move",
      names: [`shared_${run}`, `own_${run}`],
      environment: process.env,
    });
    if (!sharedEndpoint || !ownEndpoint) throw new Error("No migrated test databases");
    databases = { shared: sharedEndpoint.database, own: ownEndpoint.database };
    shared = createClient({ url: sharedEndpoint.url });
    own = createClient({ url: ownEndpoint.url });
    // remote() runs inside the server itself, so its own native port answers.
    const port = await shared.query({ query: "SELECT getServerPort('tcp_port') AS port" });
    const [row] = (await port.json<{ port: number }>()).data;
    const server = new URL(sharedEndpoint.url);
    access = {
      address: `localhost:${row?.port ?? 9000}`,
      secure: false,
      user: decodeURIComponent(server.username) || "default",
      password: decodeURIComponent(server.password),
    };
    server.pathname = "/";
    admin = createClient({ url: server.toString() });
    ledger = new MemoryLedger();
    said = [];
    for (const trace of ["t1", "t2", "t3"]) await add({ into: shared, trace });
    await add({ into: shared, trace: "g1", tenant: "project_globex" });
  }, 180_000);

  afterEach(async () => {
    for (const database of Object.values(databases)) {
      await admin.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` });
    }
    await Promise.all([shared.close(), own.close(), admin.close()]);
  });

  /** @scenario "An organization that moves straight back keeps its rows" */
  it("keeps every row on a move out and straight back", async () => {
    await move({ direction: "out" });
    const onOwn = await tracesOn(own);
    await add({ into: own, trace: "t4" });
    await remove({ from: own, trace: "t1" });
    await move({ direction: "back" });

    expect(onOwn).toEqual(["t1", "t2", "t3"]);
    expect(await tracesOn(shared)).toEqual(["g1", "t2", "t3", "t4"]);
    expect(said.filter((line) => /Different|tries again|Opened again/.test(line))).toEqual([]);
    expect(said.filter((line) => line.startsWith("Repeated"))).toEqual([
      "Repeated 1 deletes and updates on the target",
    ]);
  }, 180_000);

  /** @scenario "A row deleted just before or during the first copy does not come back" */
  it("leaves out a row deleted before the copy, while its delete still runs, or after", async () => {
    await remove({ from: shared, trace: "t1" });
    await shared.command({ query: "SYSTEM STOP MERGES trace_summaries" });
    await remove({ from: shared, trace: "t2" });
    await add({ into: shared, trace: "t5" });
    const moved = move({
      direction: "out",
      afterStep: async (step) => {
        if (step === "copied") await remove({ from: shared, trace: "t3" });
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const saidBeforeItsEnd = [...said];
    await shared.command({ query: "SYSTEM START MERGES trace_summaries" });
    await moved;

    expect(saidBeforeItsEnd).toEqual([]);
    expect(await tracesOn(own)).toEqual(["t5"]);
    expect(said.filter((line) => /Different|tries again/.test(line))).toEqual([]);
  }, 180_000);
});
