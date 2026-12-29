/**
 * Two servers whose tables are not cut and typed alike, as an old server's are that was made before
 * its migrations were changed.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 * @vitest-environment node
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { rowsOf } from "../organization-copy.replicas.ts";
import {
  alignShapes,
  assertSameShapes,
  sayShapesToAlign,
  shapeDifferences,
} from "../organization-move.shape.ts";
import { HAS_CLICKHOUSE, MoveHarness } from "./support/organization-move.harness.ts";

/** What the old server has, each beside what the migrations make. */
const OLD_SHAPE = [
  ["`ScheduledAt` DateTime64(3) DEFAULT now64(3)", "`ScheduledAt` Nullable(DateTime64(3))"],
  ["PARTITION BY toYearWeek(ScheduledAt)", "PARTITION BY toYearWeek(UpdatedAt)"],
] as const;
/** A table of its own storage and retention, as a managed server's is. */
const OWN_SETTING = ["index_granularity = 8192", "index_granularity = 4096"] as const;
const SHAPE_OF_EVALUATIONS = {
  partition: "toYearWeek(UpdatedAt)",
  scheduledAt: "Nullable(DateTime64(3))",
  scheduledAtDefault: "",
};

type Changes = readonly (readonly [from: string, to: string])[];

describe.skipIf(!HAS_CLICKHOUSE)("given an old server that cuts its evaluations otherwise", () => {
  let harness: MoveHarness;

  /** Puts a changed table in the place of a server's own. */
  const change = async ({
    on,
    changes,
    table = "evaluation_runs",
  }: {
    on: ClickHouseClient;
    changes: Changes;
    table?: string;
  }) => {
    const [live] = await rowsOf<{ statement: string }>({
      client: on,
      query: `SELECT create_table_query AS statement FROM system.tables
        WHERE database = currentDatabase() AND name = {table:String}`,
      params: { table },
    });
    const definition = live?.statement.slice(live.statement.indexOf("(")) ?? "";
    const changed = changes.reduce((text, [from, to]) => text.replace(from, () => to), definition);
    expect(changed).not.toBe(definition);
    await on.command({ query: `CREATE TABLE changed ${changed}` });
    await on.command({ query: `EXCHANGE TABLES ${table} AND changed` });
    await on.command({ query: "DROP TABLE changed SYNC" });
  };

  const evaluate = ({
    on,
    id,
    status,
    scheduled,
    updated,
    tenant = "project_a",
  }: {
    on: ClickHouseClient;
    id: string;
    status: string;
    /** How many days ago. */
    scheduled: number;
    updated: number;
    tenant?: string;
  }) =>
    on.command({
      query: `INSERT INTO evaluation_runs (ProjectionId, TenantId, EvaluationId, Version, EvaluatorId, EvaluatorType, Status, TraceId, ScheduledAt, CreatedAt, UpdatedAt)
        SELECT '${id}', '${tenant}', '${id}', '1', 'e', 'made_up', '${status}', '${id}', now64(3) - toIntervalDay(${scheduled}), now64(3) - toIntervalDay(${scheduled}), now64(3) - toIntervalDay(${updated})`,
    });

  const evaluationsOn = (client: ClickHouseClient) =>
    rowsOf<{ id: string; status: string }>({
      client,
      query: "SELECT EvaluationId AS id, Status AS status FROM evaluation_runs FINAL ORDER BY id",
      params: {},
    });

  /** Every row, with the partition it is in and each value. */
  const storedOn = (client: ClickHouseClient) =>
    rowsOf<unknown>({
      client,
      query: "SELECT _partition_id, * FROM evaluation_runs ORDER BY EvaluationId, UpdatedAt",
      params: {},
    });

  /** The evaluations in each table that a view fills. */
  const indexedOn = async (client: ClickHouseClient) => {
    const [row] = await rowsOf<{ ids: string[]; traces: string[] }>({
      client,
      query: `SELECT (SELECT groupUniqArray(EvaluationId) FROM evaluation_runs_id_index) AS ids,
        (SELECT groupUniqArray(TraceId) FROM evaluation_runs_by_trace_id_index) AS traces`,
      params: {},
    });
    return { ids: row?.ids.toSorted(), traces: row?.traces.toSorted() };
  };

  const shapeOn = async (client: ClickHouseClient) => {
    const [row] = await rowsOf<Record<string, string>>({
      client,
      query: `SELECT t.partition_key AS partition, c.type AS scheduledAt, c.default_expression AS scheduledAtDefault
        FROM system.tables AS t INNER JOIN system.columns AS c ON c.database = t.database AND c.table = t.name
        WHERE t.database = currentDatabase() AND t.name = 'evaluation_runs' AND c.name = 'ScheduledAt'`,
      params: {},
    });
    return row;
  };

  const besideOn = (client: ClickHouseClient) =>
    rowsOf<unknown>({
      client,
      query: `SELECT name FROM system.tables
        WHERE database = currentDatabase() AND startsWith(name, '_same_shape_')`,
      params: {},
    });

  const servers = async () => ({
    source: await harness.server("shared"),
    target: await harness.server("own"),
  });
  const align = async () => alignShapes({ ...(await servers()), say: () => undefined });

  beforeEach(async () => {
    harness = await MoveHarness.open();
    await change({ on: harness.shared, changes: OLD_SHAPE });
  }, 180_000);
  afterEach(async () => {
    vi.restoreAllMocks();
    await harness.close();
  }, 60_000);

  /** @scenario "An empty table of the new server gets the shape of the old server's" */
  it("makes the new server's table again, with its own settings, and the views still fill", async () => {
    await change({ on: harness.own, changes: [OWN_SETTING] });

    await align();

    expect(await shapeOn(harness.own)).toEqual(SHAPE_OF_EVALUATIONS);
    expect(await besideOn(harness.own)).toEqual([]);
    const [settings] = await rowsOf<{ engine: string }>({
      client: harness.own,
      query: `SELECT engine_full AS engine FROM system.tables
        WHERE database = currentDatabase() AND name = 'evaluation_runs'`,
      params: {},
    });
    expect(settings?.engine).toContain("index_granularity = 4096");
    await evaluate({ on: harness.own, id: "e1", status: "ok", scheduled: 1, updated: 1 });
    expect(await indexedOn(harness.own)).toEqual({ ids: ["e1"], traces: ["e1"] });
  }, 120_000);

  /** @scenario "A table made again keeps the access that its name has" */
  it("shows a limited reader the rows of its own tenant and no others", async () => {
    const { database } = await harness.server("own");
    const user = `test_shape_reader_${database.split("_").at(-1)}`;
    const password = crypto.randomUUID();
    const admin = (query: string) => harness.own.command({ query });
    await admin(`CREATE USER ${user} IDENTIFIED BY '${password}'`);
    try {
      await admin(`CREATE VIEW evaluations_view AS SELECT * FROM evaluation_runs`);
      await admin(`GRANT SELECT ON ${database}.* TO ${user}`);
      await admin(
        `CREATE ROW POLICY ${user} ON ${database}.evaluation_runs USING TenantId = 'project_a' TO ${user}`,
      );
      await align();
      for (const tenant of ["project_a", "project_b"]) {
        const id = `of_${tenant}`;
        await evaluate({ on: harness.own, id, status: "ok", scheduled: 1, updated: 1, tenant });
      }
      const url = harness.ownAddress();
      const reader = createClient({ url, username: user, password, database });
      const seen = await rowsOf<unknown>({
        client: reader,
        query: "SELECT EvaluationId AS id FROM evaluation_runs",
        params: {},
      });
      await reader.close();
      expect(seen).toEqual([{ id: "of_project_a" }]);
      const throughTheView = await rowsOf<unknown>({
        client: harness.own,
        query: "SELECT EvaluationId AS id FROM evaluations_view ORDER BY id",
        params: {},
      });
      expect(throughTheView).toHaveLength(2);
    } finally {
      await admin(`DROP ROW POLICY IF EXISTS ${user} ON ${database}.evaluation_runs`);
      await admin(`DROP USER ${user}`);
    }
  }, 120_000);

  /** @scenario "Evaluations move out and back between tables that were cut otherwise" */
  it("moves evaluations with versions in several weeks, and back again", async () => {
    const { shared, own } = harness;
    await evaluate({ on: shared, id: "e1", status: "started", scheduled: 30, updated: 30 });
    await evaluate({ on: shared, id: "e1", status: "ok", scheduled: 30, updated: 16 });
    await evaluate({ on: shared, id: "e2", status: "started", scheduled: 23, updated: 23 });
    await align();

    const out = await harness.driver({
      direction: "out",
      afterStep: async (step) => {
        if (step !== "prepared") return;
        await evaluate({ on: shared, id: "e2", status: "ok", scheduled: 23, updated: 0 });
        await evaluate({ on: shared, id: "e3", status: "started", scheduled: 9, updated: 0 });
      },
    });
    const { late } = await out.run();

    expect(late).toEqual([]);
    const moved = [
      { id: "e1", status: "ok" },
      { id: "e2", status: "ok" },
      { id: "e3", status: "started" },
    ];
    expect(await evaluationsOn(own)).toEqual(moved);
    expect(await storedOn(own)).toEqual(await storedOn(shared));
    expect(await indexedOn(own)).toEqual(await indexedOn(shared));

    await evaluate({ on: own, id: "e3", status: "failed", scheduled: 9, updated: -1 });
    await (await harness.driver({ direction: "back" })).run();

    expect(await evaluationsOn(shared)).toEqual([
      ...moved.slice(0, 2),
      { id: "e3", status: "failed" },
    ]);
    expect(await shapeOn(shared)).toEqual(SHAPE_OF_EVALUATIONS);
  }, 180_000);

  /** @scenario "A first copy of another release is not made again" */
  it("goes on from a full copy that is recorded, and changes no table that holds rows", async () => {
    const { shared, own, ledger } = harness;
    await evaluate({ on: shared, id: "e1", status: "ok", scheduled: 30, updated: 30 });
    await evaluate({ on: shared, id: "e2", status: "started", scheduled: 9, updated: 9 });
    await change({ on: own, changes: OLD_SHAPE });
    const since = await ledger.now();
    await (await harness.copyOut({ request: { kind: "full", window: {} } })).copy();
    await ledger.recordCopied({ direction: "out", since });
    await evaluate({ on: shared, id: "e2", status: "ok", scheduled: 9, updated: 0 });

    const { late } = await (await harness.driver({ direction: "out" })).run();

    expect(late).toEqual([]);
    expect(harness.said.filter((line) => line.startsWith("Full copy"))).toEqual([]);
    expect(await evaluationsOn(own)).toEqual([
      { id: "e1", status: "ok" },
      { id: "e2", status: "ok" },
    ]);
    expect(await storedOn(own)).toEqual(await storedOn(shared));
  }, 180_000);

  /** @scenario "Tables are changed only while the upgrade lease is held" */
  it("stops between two tables once the lease is lost, and leaves none half made", async () => {
    await change({
      on: harness.shared,
      table: "stored_spans",
      changes: [["PARTITION BY toYearWeek(StartTime)", "PARTITION BY toYYYYMM(StartTime)"]],
    });
    const lease = new AbortController();
    const lost = new Error("the lease was lost");

    const aligning = alignShapes({
      ...(await servers()),
      say: () => lease.abort(lost),
      signal: lease.signal,
    });

    await expect(aligning).rejects.toBe(lost);
    expect(await shapeDifferences(await servers())).toHaveLength(1);
    expect(await besideOn(harness.own)).toEqual([]);
  }, 120_000);

  /** @scenario "A lease lost while a table is made again stops the next change" */
  it.each([
    { during: "CREATE TABLE", next: "EXCHANGE TABLES", isSwapped: false },
    { during: "EXCHANGE TABLES", next: "DROP TABLE", isSwapped: true },
  ])(
    "stops before $next when it is lost during $during",
    async ({ during, next, isSwapped }) => {
      const lease = new AbortController();
      const lost = new Error("the lease was lost");
      const before = await shapeOn(harness.own);
      const send = harness.own.command.bind(harness.own);
      const sent: string[] = [];
      const spy = vi.spyOn(harness.own, "command").mockImplementation(async (command) => {
        sent.push(command.query);
        const answer = await send(command);
        if (command.query.startsWith(during)) lease.abort(lost);
        return answer;
      });

      const aligning = alignShapes({
        ...(await servers()),
        say: () => undefined,
        signal: lease.signal,
      });

      await expect(aligning).rejects.toBe(lost);
      expect(sent.filter((query) => query.startsWith(next))).toEqual([]);
      expect(await shapeOn(harness.own)).toEqual(isSwapped ? SHAPE_OF_EVALUATIONS : before);
      expect(await besideOn(harness.own)).toHaveLength(1);
      spy.mockRestore();
      await align();
      expect(await shapeOn(harness.own)).toEqual(SHAPE_OF_EVALUATIONS);
      expect(await besideOn(harness.own)).toEqual([]);
    },
    180_000,
  );

  /** @scenario "A table with rows is not made again" */
  it("refuses a table of the new server that holds rows, and leaves it", async () => {
    await evaluate({ on: harness.own, id: "e1", status: "ok", scheduled: 1, updated: 1 });

    await expect(align()).rejects.toThrow(/evaluation_runs is not empty on every replica/);

    expect(await evaluationsOn(harness.own)).toEqual([{ id: "e1", status: "ok" }]);
    expect(await besideOn(harness.own)).toEqual([]);
  }, 120_000);

  /** @scenario "A dry run says what a run makes again, and what would stop it" */
  it("says whether the table it would make again is empty, and changes nothing", async () => {
    const shape = await shapeOn(harness.own);
    const said: string[] = [];
    const plan = async () =>
      sayShapesToAlign({ ...(await servers()), say: (line) => said.push(line) });
    await plan();
    await evaluate({ on: harness.own, id: "e1", status: "ok", scheduled: 1, updated: 1 });
    await plan();

    expect(said).toEqual([
      "A run first makes again, as they are empty: evaluation_runs",
      expect.stringMatching(
        /^A run stops before it copies, .*: evaluation_runs \(1 on \S+\)\. .* empty the tables there first$/,
      ),
    ]);
    expect(await shapeOn(harness.own)).toEqual(shape);
    expect(await evaluationsOn(harness.own)).toEqual([{ id: "e1", status: "ok" }]);
  }, 120_000);

  /** @scenario "A row that arrives while a table is made again stays in the live table" */
  it("puts the old table back when a row came in the meantime", async () => {
    const send = harness.own.command.bind(harness.own);
    let isIn = false;
    vi.spyOn(harness.own, "command").mockImplementation(async (command) => {
      if (command.query.startsWith("EXCHANGE") && !isIn) {
        isIn = true;
        await evaluate({ on: harness.own, id: "e1", status: "ok", scheduled: 1, updated: 1 });
      }
      return send(command);
    });

    await expect(align()).rejects.toThrow(/is not empty on every replica/);

    expect(await evaluationsOn(harness.own)).toEqual([{ id: "e1", status: "ok" }]);
  }, 120_000);

  /** @scenario "A run that stopped while it made a table again is finished by the next one" */
  it.each(["EXCHANGE TABLES", "DROP TABLE"])(
    "goes on after a stop before %s",
    async (statement) => {
      const send = harness.own.command.bind(harness.own);
      const spy = vi
        .spyOn(harness.own, "command")
        .mockImplementation((command) =>
          command.query.startsWith(statement)
            ? Promise.reject(new Error("the driver died"))
            : send(command),
        );
      await expect(align()).rejects.toThrow(/the driver died/);
      expect(await besideOn(harness.own)).toHaveLength(1);
      spy.mockRestore();

      await align();

      expect(await shapeOn(harness.own)).toEqual(SHAPE_OF_EVALUATIONS);
      expect(await besideOn(harness.own)).toEqual([]);
    },
    120_000,
  );

  /** @scenario "Tables that tell rows apart otherwise stop the move" */
  it.each([
    ["sorting key", "ORDER BY (TenantId, EvaluationId)", "ORDER BY (TenantId, TraceId)"],
    ["engine", "ReplacingMergeTree(UpdatedAt)", "ReplacingMergeTree(CreatedAt)"],
    ["partitions", "PARTITION BY toYearWeek(ScheduledAt) ", ""],
  ])(
    "refuses another %s, even in an empty table",
    async (_part, from, to) => {
      const settings = [
        "allow_dimensions_outside_sorting_key = 1",
        "allow_nullable_key = 1",
      ] as const;
      await change({ on: harness.own, changes: [[from, to], settings] });
      const before = await shapeOn(harness.own);

      await expect(align()).rejects.toMatchObject({ code: "move_tables_differ" });

      expect(await shapeOn(harness.own)).toEqual(before);
    },
    120_000,
  );

  /** @scenario "A move back never changes the tables of the shared server" */
  it("refuses a difference and names it, without a change on either server", async () => {
    const { source: shared, target: own } = await servers();
    const before = [await shapeOn(harness.shared), await shapeOn(harness.own)];

    await expect(assertSameShapes({ source: own, target: shared })).rejects.toThrow(
      /evaluation_runs \(partitions by toYearWeek\(ScheduledAt\), was toYearWeek\(UpdatedAt\)/,
    );

    expect([await shapeOn(harness.shared), await shapeOn(harness.own)]).toEqual(before);
    expect(await shapeDifferences({ source: own, target: own })).toEqual([]);
  }, 120_000);
});
