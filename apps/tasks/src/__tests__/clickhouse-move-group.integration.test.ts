/**
 * Groups of organizations move to a placement and back, over a real Postgres and a real
 * ClickHouse. Requires LANGWATCH_TEST_DATABASE_URL and LANGWATCH_TEST_CLICKHOUSE_URL.
 * Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 * @vitest-environment node
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { fenceLabelOf } from "@langwatch/clickhouse-migrations";
import {
  A_TABLE_OF_EACH_KIND,
  startMigratedTestClickHouses,
} from "@langwatch/clickhouse-migrations/testing";
import { PlacementMoveLedger } from "@langwatch/process-stores/placement-move-ledger";
import { ledgerTables } from "@langwatch/upgrade";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { clickhouseMoveGroup, type GroupStep } from "../clickhouse-move-group.ts";
import type { LeasedRun } from "../migration-lock.ts";
import { openPlacementPostgres, type PlacementPostgres } from "./support/placement-postgres.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const CH_URL = process.env.LANGWATCH_TEST_CLICKHOUSE_URL;
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const PLACEMENT = `placement_t${RUN}`;
const TIMEOUT_MS = 280_000;

describe.skipIf(!DB_URL || !CH_URL)("given organizations on the shared server", () => {
  let postgres: PlacementPostgres;
  let shared: ClickHouseClient;
  let placement: ClickHouseClient;
  let environment: Record<string, string>;
  let dropServers: () => Promise<void>;
  /** The ids of one test: its organizations sort by their letter. */
  let org: (letter: string) => string;
  let sequence = 0;
  const said: string[] = [];

  const input = () => ({
    environment,
    connections: {
      database: {
        client: postgres.client,
        sql: postgres.pool,
        hold: (run: LeasedRun) => run({ signal: new AbortController().signal }),
      },
    },
  });

  const move = ({
    args = [],
    afterStep,
    from = input(),
  }: {
    args?: readonly string[];
    afterStep?: (input: GroupStep) => Promise<void>;
    from?: ReturnType<typeof input>;
  } = {}) =>
    clickhouseMoveGroup({
      input: from,
      // The free disk of the machine that runs the test is not under test.
      args: [
        "--placement",
        PLACEMENT,
        "--dry-run=false",
        "--min-free-disk-percent=1",
        "--max-server-memory-percent=0",
        ...args,
      ],
      timing: { watchLateMs: 0 },
      ...(afterStep === undefined ? {} : { afterStep }),
    });

  const write = async ({
    server,
    tenantId,
    trace,
  }: {
    server: ClickHouseClient;
    tenantId: string;
    trace: string;
  }) => {
    await server.command({
      query: `INSERT INTO trace_summaries (TenantId, TraceId, OccurredAt, CreatedAt, UpdatedAt)
        SELECT {tenantId:String}, {trace:String}, at, at, now64(3)
        FROM (SELECT now64(3) - toIntervalHour(2) AS at)`,
      query_params: { tenantId, trace },
    });
  };

  /** What a server holds of this test's organizations, as `tenant trace`. */
  const tracesOn = async (server: ClickHouseClient): Promise<string[]> => {
    const found = await server.query({
      query: `SELECT DISTINCT concat(TenantId, ' ', TraceId) AS row FROM trace_summaries
        WHERE endsWith(TenantId, {suffix:String}) ORDER BY row`,
      query_params: { suffix: org("").slice(1) },
      format: "JSONEachRow",
    });
    return (await found.json<{ row: string }>()).map(({ row }) => row);
  };

  const projectOf = (letter: string) => org(`p${letter}`);

  /** Organizations by letter, each with a trace of its own and one of its project. */
  const addOrganizations = async (letters: string) => {
    for (const letter of letters) {
      await postgres.add({ [org(letter)]: projectOf(letter) });
      await write({ server: shared, tenantId: org(letter), trace: "1" });
      await write({ server: shared, tenantId: projectOf(letter), trace: "2" });
    }
  };

  const waysLeft: string[] = [];

  /** What a driver leaves that died while the writes of `a` waited to go to the placement. */
  const dieHolding = async () => {
    await addOrganizations("a");
    const ledger = PlacementMoveLedger.forGroup({
      prisma: postgres.client,
      placementId: PLACEMENT,
      members: [org("a")],
      rosterTable: '"unused"',
    });
    const way = `langwatch_move_${fenceLabelOf({ label: PLACEMENT, organizationId: PLACEMENT })}_1`;
    waysLeft.push(way);
    await shared.command({ query: `CREATE DATABASE ${way}` });
    const number = await ledger.prepare({
      from: await ledger.read(),
      direction: "out",
      way: { writeDatabase: way, writeRole: null, returnRole: null },
    });
    await ledger.hold({ number, forMs: 15_000 });
    return way;
  };

  /** The task's input while nothing answers at the placement's address. */
  const inputWithoutPlacement = () => ({
    ...input(),
    environment: {
      ...environment,
      [`CLICKHOUSE_URL__t${RUN}__${PLACEMENT}`]: "http://127.0.0.1:1/langwatch",
    },
  });

  const isOnShared = async (database: string) => {
    const found = await shared.query({
      query: "SELECT name FROM system.databases WHERE name = {database:String}",
      query_params: { database },
      format: "JSONEachRow",
    });
    return (await found.json()).length === 1;
  };

  const recordOf = () =>
    postgres.client.clickHouseServerMove.findUniqueOrThrow({
      where: { organizationId: PLACEMENT },
    });

  const prepare = () =>
    clickhouseMoveGroup({ input: input(), args: ["--placement", PLACEMENT, "--prepare"] });

  const check = (...args: string[]) =>
    clickhouseMoveGroup({
      input: input(),
      args: ["--placement", PLACEMENT, "--check", "--max-server-memory-percent=0", ...args],
    });

  /** What the app does when a trace is deleted. */
  const deleteTrace = async ({
    server,
    tenantId,
    trace,
  }: {
    server: ClickHouseClient;
    tenantId: string;
    trace: string;
  }) => {
    await server.command({
      query: `ALTER TABLE trace_summaries DELETE
        WHERE TenantId = {tenantId:String} AND TraceId = {trace:String}`,
      query_params: { tenantId, trace },
      clickhouse_settings: { mutations_sync: "2" },
    });
  };

  /** The column whose week cuts a server's evaluations. */
  const cutOf = async (server: ClickHouseClient): Promise<string> => {
    const found = await server.query({
      query: `SELECT partition_key AS cut, create_table_query AS statement FROM system.tables
        WHERE database = currentDatabase() AND name = 'evaluation_runs'`,
      format: "JSONEachRow",
    });
    const [table] = await found.json<{ cut: string }>();
    return table?.cut ?? "";
  };

  /** Makes a server's evaluations again, empty and cut by the week of `column`. */
  const cutBy = async ({ server, column }: { server: ClickHouseClient; column: string }) => {
    const found = await server.query({
      query: `SELECT create_table_query AS statement FROM system.tables
        WHERE database = currentDatabase() AND name = 'evaluation_runs'`,
      format: "JSONEachRow",
    });
    const [{ statement } = { statement: "" }] = await found.json<{ statement: string }>();
    const definition = statement
      .slice(statement.indexOf("("))
      .replace(/PARTITION BY toYearWeek\(\w+\)/, `PARTITION BY toYearWeek(${column})`);
    for (const query of [
      `CREATE TABLE cut_again ${definition}`,
      "EXCHANGE TABLES evaluation_runs AND cut_again",
      "DROP TABLE cut_again SYNC",
    ]) {
      await server.command({ query });
    }
  };

  /** What production has: its older table is cut otherwise than the migrations cut a new one. */
  const cutDifferently = async () => {
    await cutBy({ server: shared, column: "UpdatedAt" });
    await cutBy({ server: placement, column: "ScheduledAt" });
  };

  /** A step that fails for every group with one of these organizations. */
  const failingFor =
    (letters: string) =>
    async ({ step, members }: GroupStep) => {
      const isAmong = letters.split("").some((letter) => members.includes(org(letter)));
      if (step === "prepared" && isAmong) throw new Error("its move failed");
    };

  beforeAll(async () => {
    const [from, to] = await startMigratedTestClickHouses({
      suite: "move-group",
      names: [`shared_${RUN}`, `placement_${RUN}`],
      tables: A_TABLE_OF_EACH_KIND,
      environment: process.env,
    });
    if (!from || !to || !DB_URL) throw new Error("No migrated test databases");
    [shared, placement] = [createClient({ url: from.url }), createClient({ url: to.url })];
    const port = await shared.query({
      query: "SELECT getServerPort('tcp_port') AS port",
      format: "JSONEachRow",
    });
    const [native] = await port.json<{ port: number }>();
    environment = {
      CLICKHOUSE_URL: from.url,
      [`CLICKHOUSE_URL__t${RUN}__${PLACEMENT}`]: to.url,
      CLICKHOUSE_COPY_SOURCE_ADDRESS: `127.0.0.1:${native?.port}`,
    };
    dropServers = async () => {
      const admin = createClient({ url: new URL("/", from.url).toString() });
      for (const { database } of [from, to]) {
        await admin.command({ query: `DROP DATABASE ${database} SYNC` });
      }
      await Promise.all([admin.close(), shared.close(), placement.close()]);
    };
    postgres = await openPlacementPostgres({ url: DB_URL, name: `move_group_${RUN}` });
  }, TIMEOUT_MS);

  beforeEach(async () => {
    const suffix = `_${RUN}_${sequence++}`;
    org = (letter) => `${letter}${suffix}`;
    said.length = 0;
    vi.spyOn(process.stdout, "write").mockImplementation((line) => said.push(String(line)) > 0);
    // Another organization that stays, so the list is not empty.
    await postgres.hold("organization_on_a_plan");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const way of waysLeft.splice(0)) {
      await shared.command({ query: `DROP DATABASE IF EXISTS ${way} SYNC` });
    }
    await postgres.clear();
  });

  afterAll(async () => {
    await postgres?.close();
    await dropServers?.();
  });

  /** @scenario "A group moves to a placement and the old server keeps its rows" */
  /** @scenario "A group moves back with what was written on the placement" */
  it(
    "moves a group out and back, and deletes nothing on the server it leaves",
    async () => {
      await addOrganizations("ab");
      const before = await tracesOn(shared);

      await move();
      const moved = await postgres.labels();
      const there = await tracesOn(placement);
      const left = await tracesOn(shared);
      // `n` signed up on the placement, and `a` wrote there since.
      await postgres.add({ [org("n")]: projectOf("n") });
      // The way back takes what moved, approved or not.
      await postgres.takeOff({ organizationId: org("a"), decision: "approved" });
      await postgres.client.organization.update({
        where: { id: org("n") },
        data: { privateClickHouseLabel: PLACEMENT },
      });
      await write({ server: placement, tenantId: org("n"), trace: "3" });
      await write({ server: placement, tenantId: projectOf("a"), trace: "4" });
      await move({ args: ["--to=shared"] });

      expect(before).toHaveLength(4);
      expect(moved).toEqual({ [org("a")]: PLACEMENT, [org("b")]: PLACEMENT });
      expect([there, left]).toEqual([before, before]);
      expect(await postgres.labels()).toEqual({
        [org("a")]: null,
        [org("b")]: null,
        [org("n")]: PLACEMENT,
      });
      const written = `${projectOf("a")} 4`;
      expect(await tracesOn(shared)).toEqual([...before, written].toSorted());
      expect(await tracesOn(placement)).toEqual([...before, written, `${org("n")} 3`].toSorted());
      expect(await recordOf()).toMatchObject({
        phase: "open",
        writeDatabase: null,
        writeRole: null,
      });
    },
    TIMEOUT_MS,
  );

  /** @scenario "A check finds rows that reached the server a group left after its move" */
  it(
    "says that nothing is left, and names the table once a process wrote there again",
    async () => {
      await addOrganizations("ab");
      await expect(check()).rejects.toThrow("No group has moved yet");
      await move();

      await check();
      const saidWhenClean = said.join("");
      await write({ server: shared, tenantId: projectOf("a"), trace: "stray" });
      const checking = check();

      await expect(checking).rejects.toMatchObject({
        code: "rows_missing_on_the_new_server",
        message: expect.stringContaining("trace_summaries 1"),
      });
      expect(saidWhenClean).toContain("No row is on the server they left that the new one lacks");
      expect(await tracesOn(placement)).not.toContain(`${projectOf("a")} stray`);
      await move({ args: [`--orgs=${org("a")},${org("b")}`] });
      expect(await tracesOn(placement)).toContain(`${projectOf("a")} stray`);
    },
    TIMEOUT_MS,
  );

  /** @scenario "A plan says how many processes are on the serving list" */
  it("counts the processes that serve, by role, and writes nothing", async () => {
    await addOrganizations("a");
    const { roster } = await ledgerTables({ postgres: postgres.pool });
    for (const [id, role] of [
      ["pod-1", "api"],
      ["pod-2", "worker"],
      ["pod-3", "worker"],
    ]) {
      await postgres.pool.query(
        `INSERT INTO ${roster} ("process_id", "role", "image", "steps", "started_at", "heartbeat_at")
         VALUES ($1, $2, 'one', '[]', now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`,
        [id, role],
      );
    }

    await clickhouseMoveGroup({
      input: input(),
      args: ["--placement", PLACEMENT, "--min-free-disk-percent=1"],
    });
    await postgres.pool.query(`TRUNCATE ${roster}`);

    expect(said.join("")).toContain("Processes on the serving list: api 1, worker 2.");
    expect(await postgres.labels()).toEqual({ [org("a")]: null });
  }, 60_000);

  /** @scenario "A placement is prepared before the first sign-up starts there" */
  it(
    "gives the placement's empty tables the shared server's shape, and moves nobody",
    async () => {
      await addOrganizations("a");
      await cutDifferently();

      await prepare();

      expect(await cutOf(placement)).toBe("toYearWeek(UpdatedAt)");
      expect(await recordOf()).toMatchObject({ phase: "open", preparedAt: expect.any(Date) });
      expect(await postgres.labels()).toEqual({ [org("a")]: null });
      expect(said.join("")).toContain("The placement is prepared");
    },
    TIMEOUT_MS,
  );

  /** @scenario "Tables are changed only while the upgrade lease is held" */
  it(
    "changes no table and records nothing once the lease is lost",
    async () => {
      await cutDifferently();
      const lost = new Error("the lease was lost");
      const { environment: variables, connections } = input();
      const database = {
        ...connections.database,
        hold: (run: LeasedRun) => run({ signal: AbortSignal.abort(lost) }),
      };

      const preparing = clickhouseMoveGroup({
        input: { environment: variables, connections: { database } },
        args: ["--placement", PLACEMENT, "--prepare"],
      });

      await expect(preparing).rejects.toBe(lost);
      expect(await cutOf(placement)).toBe("toYearWeek(ScheduledAt)");
      const prepared = { organizationId: PLACEMENT, preparedAt: { not: null } };
      expect(await postgres.client.clickHouseServerMove.count({ where: prepared })).toBe(0);
    },
    TIMEOUT_MS,
  );

  /** @scenario "Preparing a placement stops where a table that differs holds rows" */
  it(
    "names the table that holds a row, and does not record the placement as prepared",
    async () => {
      await cutDifferently();
      await placement.command({
        query: `INSERT INTO evaluation_runs (TenantId, EvaluationId, EvaluatorId, ScheduledAt, UpdatedAt)
          SELECT 'project_signed_up', 'e1', 'e', now64(3), now64(3)`,
      });

      await expect(prepare()).rejects.toThrow("evaluation_runs is not empty on every replica");

      expect(await cutOf(placement)).toBe("toYearWeek(ScheduledAt)");
      const prepared = { organizationId: PLACEMENT, preparedAt: { not: null } };
      expect(await postgres.client.clickHouseServerMove.count({ where: prepared })).toBe(0);
      await placement.command({ query: "TRUNCATE TABLE evaluation_runs SYNC" });
    },
    TIMEOUT_MS,
  );

  /** @scenario "A group's move gives the placement's empty tables the shape of the shared server's" */
  it(
    "moves a group to a placement whose empty tables have another shape",
    async () => {
      await addOrganizations("a");
      await cutDifferently();

      await move();

      expect(await cutOf(placement)).toBe("toYearWeek(UpdatedAt)");
      expect(await postgres.labels()).toEqual({ [org("a")]: PLACEMENT });
    },
    TIMEOUT_MS,
  );

  /** @scenario "One organization that fails stops only itself" */
  it(
    "moves the rest of a group in parts, and names the one that stayed",
    async () => {
      await addOrganizations("abc");
      const before = await tracesOn(shared);

      const moving = move({ afterStep: failingFor("b") });

      await expect(moving).rejects.toMatchObject({
        code: "placement_move_incomplete",
        message: `${org("b")} stayed where it was: its move failed`,
      });
      expect(await postgres.labels()).toEqual({
        [org("a")]: PLACEMENT,
        [org("b")]: null,
        [org("c")]: PLACEMENT,
      });
      expect(await tracesOn(shared)).toEqual(before);
      expect(await recordOf()).toMatchObject({ phase: "open", writeDatabase: null });
      const ofTheMoved = before.filter((row) => /^p?[ac]_/.test(row));
      expect(await tracesOn(placement)).toEqual(expect.arrayContaining(ofTheMoved));
      expect(said.join("")).toContain("Moved 2 organizations");
      const moved = `${org("a")},${org("c")}`;
      expect(said.join("")).toContain(`--placement ${PLACEMENT} --check --orgs=${moved}\n`);

      await write({ server: shared, tenantId: org("a"), trace: "stray" });
      await expect(check(), "a moved in another part than the last").rejects.toMatchObject({
        code: "rows_missing_on_the_new_server",
        message: expect.stringContaining("trace_summaries 1."),
      });
      await expect(check(`--orgs=${moved}`)).rejects.toMatchObject({
        code: "rows_missing_on_the_new_server",
      });
      await check(`--orgs=${org("c")}`);
    },
    TIMEOUT_MS,
  );

  /** @scenario "No other group moves after one that ended with work left" */
  it(
    "begins no second group once the first one switched and then failed",
    async () => {
      await addOrganizations("ab");

      const moving = move({
        args: ["--group-size=1", "--groups=2"],
        afterStep: async ({ step }) => {
          if (step === "switched") throw new Error("rows are missing");
        },
      });

      await expect(moving).rejects.toMatchObject({
        code: "placement_move_incomplete",
        message: expect.stringMatching(
          new RegExp(`^${org("a")} moved, and needs another run .*: rows are missing$`),
        ),
      });
      expect(await postgres.labels()).toEqual({ [org("a")]: PLACEMENT, [org("b")]: null });
    },
    TIMEOUT_MS,
  );

  /** @scenario "One that stays after its copy does not keep the next group from moving" */
  it(
    "goes on with the next group when the one an earlier run copied stays again",
    async () => {
      await addOrganizations("ab");
      const again = { args: ["--group-size=1"], afterStep: failingFor("a") };
      await expect(move(again)).rejects.toThrow(`${org("a")} stayed where it was`);

      await expect(move(again)).rejects.toMatchObject({
        message: `${org("a")} stayed where it was: its move failed`,
      });

      expect(await postgres.labels()).toEqual({ [org("a")]: null, [org("b")]: PLACEMENT });
    },
    TIMEOUT_MS,
  );

  /** @scenario "The task stops when too many organizations fail" */
  it(
    "tries no other organization once as many failed as it takes",
    async () => {
      await addOrganizations("abcd");

      const moving = move({ args: ["--most-failures=1"], afterStep: failingFor("abcd") });

      await expect(moving).rejects.toThrow(
        new RegExp(`^${org("a")} stayed where it was: .*\\n3 organizations were not tried again$`),
      );
      expect(new Set(Object.values(await postgres.labels()))).toEqual(new Set([null]));
    },
    TIMEOUT_MS,
  );

  /** @scenario "An organization on the list of those that stay is refused by name" */
  it("refuses a group with an organization that stays, and moves none of it", async () => {
    await addOrganizations("ab");
    await postgres.hold(org("b"));

    const moving = move({ args: [`--orgs=${org("a")},${org("b")}`] });

    await expect(moving).rejects.toMatchObject({
      code: "placement_group_changed",
      message: `these organizations may not move to a placement: ${org("b")} (it is on the list of those that stay)`,
    });
    expect(await postgres.labels()).toEqual({ [org("a")]: null, [org("b")]: null });
    expect(await tracesOn(placement)).toEqual([]);
  }, 60_000);

  /** @scenario "An organization that was not approved is refused with that reason" */
  it("moves no organization that is on no list, named or not", async () => {
    await addOrganizations("a");
    await postgres.takeOff({ organizationId: org("a"), decision: "approved" });

    await move();
    const named = move({ args: [`--orgs=${org("a")}`] });

    await expect(named).rejects.toMatchObject({
      code: "placement_group_changed",
      message: `these organizations may not move to a placement: ${org("a")} (it is not on the approved list)`,
    });
    expect(said.join("")).toContain("Moved 0 organizations");
    expect(await postgres.labels()).toEqual({ [org("a")]: null });
    expect(await tracesOn(placement)).toEqual([]);
  }, 60_000);

  /** @scenario "No group moves while the list of those that stay is empty" */
  it("moves nothing while no organization is on the list of those that stay", async () => {
    await postgres.clear();
    await addOrganizations("a");

    await expect(move()).rejects.toThrow(/list of organizations that stay is empty/);
    expect(await postgres.labels()).toEqual({ [org("a")]: null });
  }, 60_000);

  /** @scenario "The group is read again right before it moves" */
  it(
    "leaves out an organization that got a plan while the group before it moved",
    async () => {
      await addOrganizations("abc");

      await move({
        args: ["--group-size=1", "--groups=2"],
        afterStep: async ({ step, members }) => {
          if (step !== "switched" || !members.includes(org("a"))) return;
          await postgres.subscribe({ organizationId: org("b"), status: "ACTIVE" });
        },
      });

      expect(await postgres.labels()).toEqual({
        [org("a")]: PLACEMENT,
        [org("b")]: null,
        [org("c")]: PLACEMENT,
      });
    },
    TIMEOUT_MS,
  );

  /** @scenario "An organization that may no longer move stops the switch of its group" */
  it(
    "does not switch an organization that was held while its rows were copied",
    async () => {
      await addOrganizations("a");

      const moving = move({
        args: [`--orgs=${org("a")}`],
        afterStep: async ({ step }) => {
          if (step === "copied") await postgres.hold(org("a"));
        },
      });

      await expect(moving).rejects.toThrow(
        `${org("a")} stayed where it was: these organizations may not move to a placement: ${org("a")} (it is on the list of those that stay)`,
      );
      expect(await postgres.labels()).toEqual({ [org("a")]: null });
      expect(await recordOf()).toMatchObject({ phase: "open", writeDatabase: null });
    },
    TIMEOUT_MS,
  );

  /** @scenario "An organization that may no longer move stops the switch of its group" */
  it(
    "names an organization that was held during the copy, and moves the rest of its group",
    async () => {
      await addOrganizations("ab");
      let isFirst = true;

      const moving = move({
        afterStep: async ({ step }) => {
          if (step === "copied" && isFirst) await postgres.hold(org("b"));
          if (step === "copied") isFirst = false;
        },
      });

      await expect(moving).rejects.toMatchObject({
        code: "placement_move_incomplete",
        message: `${org("b")} stayed where it was: it may no longer move to a placement (it is on the list of those that stay)`,
      });
      expect(await postgres.labels()).toEqual({ [org("a")]: PLACEMENT, [org("b")]: null });
    },
    TIMEOUT_MS,
  );

  /** @scenario "An organization whose switch is not recorded is refused where it already is" */
  it("refuses to bring late rows over for an organization with no switch, by name", async () => {
    await addOrganizations("ab");
    await postgres.pool.query(
      `INSERT INTO "ClickHouseServerMove" ("organizationId", "label", "number", "phase", "note")
       VALUES ($1, $2, 1, 'open', 'Switched')`,
      [org("a"), PLACEMENT],
    );

    const moving = move({ args: ["--to=shared", `--orgs=${org("a")},${org("b")}`] });

    await expect(moving).rejects.toMatchObject({
      code: "placement_group_changed",
      message: `no switch of these organizations is recorded: ${org("b")}`,
    });
  }, 60_000);

  /** @scenario "An operator undoes a group's move" */
  it(
    "opens the writes again after a driver that died, and drops what it made",
    async () => {
      await addOrganizations("a");
      const ledger = PlacementMoveLedger.forGroup({
        prisma: postgres.client,
        placementId: PLACEMENT,
        members: [org("a")],
        rosterTable: '"unused"',
      });
      const label = fenceLabelOf({ label: PLACEMENT, organizationId: PLACEMENT });
      const way = `langwatch_move_${label}_1`;
      await shared.command({ query: `CREATE DATABASE ${way}` });
      await ledger.prepare({
        from: await ledger.read(),
        direction: "out",
        way: { writeDatabase: way, writeRole: null, returnRole: null },
      });

      await clickhouseMoveGroup({ input: input(), args: ["--placement", PLACEMENT, "--undo"] });
      const databases = await shared.query({
        query: "SELECT name FROM system.databases WHERE name = {way:String}",
        query_params: { way },
        format: "JSONEachRow",
      });

      expect(await databases.json()).toEqual([]);
      expect(await recordOf()).toMatchObject({ phase: "open", writeDatabase: null });
      expect(await postgres.labels()).toEqual({ [org("a")]: null });
    },
    TIMEOUT_MS,
  );

  /** @scenario "An operator undoes a move to a placement that does not answer" */
  it("opens the group and drops what the move made, with the placement away", async () => {
    const way = await dieHolding();

    await clickhouseMoveGroup({
      input: inputWithoutPlacement(),
      args: ["--placement", PLACEMENT, "--undo"],
    });

    expect(await recordOf()).toMatchObject({
      phase: "open",
      writeDatabase: null,
      heldUntil: null,
      note: "Undone by the operator",
    });
    expect(await isOnShared(way)).toBe(false);
    expect(await postgres.labels()).toEqual({ [org("a")]: null });
    expect(said.join("")).toContain(`${PLACEMENT} may keep leftovers of the move`);
  }, 60_000);

  /** @scenario "A new run opens the group before it asks the placement" */
  it("opens the group in a new run too, which then moves nobody", async () => {
    await dieHolding();

    await expect(move({ from: inputWithoutPlacement() })).rejects.toMatchObject({
      code: "placement_move_incomplete",
      message: expect.stringContaining(`${org("a")} stayed where it was`),
    });

    expect(await recordOf()).toMatchObject({ phase: "open", writeDatabase: null, heldUntil: null });
    expect(await postgres.labels()).toEqual({ [org("a")]: null });
  }, 60_000);

  /** @scenario "Late rows are brought over by the switch of each organization itself" */
  it(
    "keeps a trace that was deleted in an earlier stay and stored again since",
    async () => {
      await addOrganizations("ab");
      const [a, both] = [org("a"), `--orgs=${org("a")},${org("b")}`];
      await move();
      await deleteTrace({ server: placement, tenantId: a, trace: "1" });
      await move({ args: ["--to=shared", `--orgs=${a}`] });
      const wasDeleted = await tracesOn(shared);
      await write({ server: shared, tenantId: a, trace: "1" });
      await move({ args: [`--orgs=${a}`] });
      await write({ server: shared, tenantId: a, trace: "late" });
      await write({ server: shared, tenantId: org("b"), trace: "late" });

      await expect(check(both)).rejects.toMatchObject({
        message: expect.stringContaining("trace_summaries 2."),
      });
      await move({ args: [both] });

      expect(wasDeleted).not.toContain(`${a} 1`);
      expect(await tracesOn(placement)).toEqual(
        expect.arrayContaining([`${a} 1`, `${a} late`, `${org("b")} 1`, `${org("b")} late`]),
      );
      await check(both);
    },
    TIMEOUT_MS,
  );

  /** @scenario "A check names the tables it cannot judge" */
  it(
    "does not say that no row is left where a delete changed the server that was left",
    async () => {
      await addOrganizations("a");
      await move();
      await deleteTrace({ server: shared, tenantId: org("a"), trace: "1" });
      said.length = 0;

      await check();

      expect(said.join("")).toMatch(/Could not tell .*trace_summaries/);
      expect(said.join("")).toContain("The check is not complete");
      expect(said.join("")).not.toContain("No row is on the server they left");
    },
    TIMEOUT_MS,
  );
});
