/** @vitest-environment node */

/**
 * An app process writes for an organization whose group moves to a placement and back, on a real
 * ClickHouse. Two of its databases play the two servers; the record of the move is kept here.
 * Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import type { OrganizationMoveState } from "@langwatch/clickhouse-client";
import { startTestDatabase } from "@langwatch/clickhouse-client/testing";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { buildClickHouse } from "../clickhouse-member.ts";
import { cachedTenantDirectory } from "../tenant-directory.ts";

const enabled = Boolean(process.env.LANGWATCH_TEST_CLICKHOUSE_URL ?? process.env.CI);
const PLACEMENT = "placement_free1";
const HELD_FOR_MS = 1_500;
/** Longer than a process trusts the record it last read. */
const TOO_LONG_MS = 5 * 60_000 + 1;
const NO_ROUTE = /its own ClickHouse, which this deployment cannot reach/;

describe.skipIf(!enabled)("given a process that serves a group that moves", () => {
  let admin: ClickHouseClient;
  let databases: { shared: string; placement: string; move: string };
  let recorded: OrganizationMoveState;
  /** The label Postgres has of `org_acme`. */
  let label: string | null;
  let member: ReturnType<typeof buildClickHouse>;
  /** Whether Postgres answers the processes. */
  let isReached: boolean;
  /** The numbers of the move that processes said they follow. */
  let reported: number[];
  let urls: { shared: string; placement: string };

  const fromPostgres = async <Answer>(answer: () => Answer): Promise<Answer> => {
    if (!isReached) throw new Error("Postgres is away");
    return answer();
  };

  /** A process with or without the variable of the placement's route. */
  const processOf = ({ hasRoute }: { hasRoute: boolean }) =>
    buildClickHouse({
      config: {
        url: urls.shared,
        privateRoutes: hasRoute
          ? [{ organizationId: PLACEMENT, label: "free1", url: urls.placement }]
          : [],
      },
      directory: cachedTenantDirectory({
        organizationForTenant: async (tenantId) =>
          tenantId === "project_acme" ? "org_acme" : "org_globex",
        recordedPrivateDataplaneOf: (organizationId) =>
          fromPostgres(() => ({
            clickhouseLabel: organizationId === "org_acme" ? label : null,
            s3Label: null,
          })),
      }),
      role: "api",
      moveRecords: {
        read: () => fromPostgres(() => [recorded]),
        report: async ({ report }) => void reported.push(report.number),
      },
    });

  /** The notes this process reads of a tenant, or why it refuses to. */
  const readBy = async (reader: typeof member, tenant: string) => {
    try {
      const { rows } = await reader.value.query<{ Id: string }>({
        sql: "SELECT Id FROM notes WHERE TenantId = {tenantId:String} ORDER BY Id",
        params: { tenantId: tenant },
        tenantId: tenant,
        table: "notes",
      });
      return rows.map(({ Id }) => Id);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };

  /** Moves the clock of the processes alone: the servers and the timers keep theirs. */
  const passes = (ms: number) => {
    const now = performance.now.bind(performance);
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now() + ms);
    onTestFinished(() => clock.mockRestore());
  };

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
    const endpoint = await startTestDatabase({
      suite: "placement-move-writes",
      environment: process.env,
    });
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
    urls = { shared: endpoint.url, placement: server.toString() };
    isReached = true;
    reported = [];
    member = processOf({ hasRoute: true });
    await member.answer?.();
  }, 180_000);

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

  /** @scenario "A process that heard nothing of a whole move serves no old rows" */
  it("reads and writes nothing once it did not hear of a move out for too long", async () => {
    record({ phase: "open", writeDatabase: null });
    await vi.waitFor(() => expect(reported).toContain(recorded.number), { timeout: 5_000 });
    await write({ tenant: "project_acme", id: "1" });
    isReached = false;
    label = PLACEMENT;
    record({ phase: "open" });
    await run(`INSERT INTO ${databases.placement}.notes VALUES ('project_acme', '2')`);
    passes(TOO_LONG_MS);
    const away = await readBy(member, "project_acme");
    const written = write({ tenant: "project_acme", id: "3" });
    await new Promise((resolve) => setTimeout(resolve, HELD_FOR_MS));
    const storedWhileAway = await idsIn(databases.shared);
    isReached = true;
    await written;

    expect(away).toEqual(expect.any(String));
    expect(storedWhileAway).toEqual(["project_acme 1"]);
    expect(await readBy(member, "project_acme")).toEqual(["2", "3"]);
    expect(await idsIn(databases.shared)).toEqual(["project_acme 1"]);
  }, 60_000);

  /** @scenario "A process that heard nothing of a whole move serves no old rows" */
  it("does the same for the way back", async () => {
    label = PLACEMENT;
    record({ phase: "open", writeDatabase: null });
    await vi.waitFor(() => expect(reported).toContain(recorded.number), { timeout: 5_000 });
    await write({ tenant: "project_acme", id: "1" });
    isReached = false;
    label = null;
    record({ phase: "open" });
    passes(TOO_LONG_MS);
    const away = await readBy(member, "project_acme");
    isReached = true;
    await write({ tenant: "project_acme", id: "2" });

    expect(away).toEqual(expect.any(String));
    expect(await idsIn(databases.placement)).toEqual(["project_acme 1"]);
    expect(await idsIn(databases.shared)).toEqual(["project_acme 2"]);
  }, 60_000);

  /** @scenario "A process without the placement's variable never uses the server that was left" */
  it("never says that it follows without the variable, and refuses the organization", async () => {
    const before = processOf({ hasRoute: false });
    onTestFinished(async () => before.close?.());
    await write({ tenant: "project_acme", id: "1" });
    await vi.waitFor(() => expect(reported).toEqual([recorded.number]), { timeout: 5_000 });
    const known = await readBy(before, "project_acme");
    label = PLACEMENT;
    record({ phase: "open", writeDatabase: null });
    await vi.waitFor(() => expect(reported.at(-1)).toBe(recorded.number), { timeout: 5_000 });
    const since = processOf({ hasRoute: false });
    onTestFinished(async () => since.close?.());
    const ofTheNewOne = await readBy(since, "project_acme");
    passes(TOO_LONG_MS);

    expect(known).toEqual(["1"]);
    expect(reported, "one for each number, from the process with the route").toHaveLength(2);
    expect(ofTheNewOne).toMatch(NO_ROUTE);
    // The first read after that has the label read again, and does not wait for it.
    await vi.waitFor(async () =>
      expect(String(await readBy(before, "project_acme"))).toMatch(NO_ROUTE),
    );
    expect(await readBy(before, "project_globex")).toEqual([]);
  }, 60_000);
});
