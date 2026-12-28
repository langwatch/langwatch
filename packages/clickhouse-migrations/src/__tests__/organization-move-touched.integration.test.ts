/**
 * Which partitions the hold compares, over the tables of the real schema and a real server's parts.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 * @vitest-environment node
 */
import { nowInstant } from "@langwatch/time";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { rowsOf } from "../organization-copy.replicas.ts";
import { type Compared, chooseRows } from "../organization-move.choice.ts";
import { OrganizationMoveContents } from "../organization-move.contents.ts";
import { type PartitionsByTable, partsSeenBy, together } from "../organization-move.touched.ts";
import type { MoveStep } from "../organization-move.ts";
import {
  A_TABLE_OF_EACH_KIND,
  HAS_CLICKHOUSE,
  MoveHarness,
} from "./support/organization-move.harness.ts";

const TABLE = "trace_summaries";
/** Three weeks ago, in hours. */
const OLD = 24 * 21;
const OURS = ["org_acme", "project_a"];

describe.skipIf(!HAS_CLICKHOUSE)("given two servers that were compared", () => {
  let harness: MoveHarness;

  beforeAll(async () => {
    harness = await MoveHarness.open({ tables: [...A_TABLE_OF_EACH_KIND, "gateway_spend"] });
  }, 180_000);
  afterAll(() => harness.close(), 60_000);

  const run = (query: string) =>
    harness.shared.command({ query, clickhouse_settings: { mutations_sync: "2" } });
  const add = (row: { trace: string; tenant?: string; into?: MoveHarness["own"] }) =>
    harness.add({ into: harness.shared, hoursAgo: OLD, ...row });
  const merge = () => run(`OPTIMIZE TABLE ${TABLE} FINAL`);

  const weekOf = async ({ trace }: { trace: string }): Promise<string> => {
    const [row] = await rowsOf<{ week: string }>({
      client: harness.shared,
      query: `SELECT any(_partition_id) AS week FROM ${TABLE} WHERE TraceId = {trace:String}`,
      params: { trace },
    });
    return row?.week ?? "";
  };

  const compare = async (): Promise<Compared> => {
    const source = await partsSeenBy({ server: await harness.server("shared") });
    const seen = { source, target: await partsSeenBy({ server: await harness.server("own") }) };
    const none = new Map();
    const since = nowInstant().subtract({ minutes: 20 }).toString();
    return { seen, older: seen, since, tenantIds: OURS, differing: none, onlyLately: none };
  };

  const choose = async ({
    compared,
    changed = new Map(),
    tenantIds = OURS,
  }: {
    compared: Compared;
    changed?: PartitionsByTable;
    tenantIds?: readonly string[];
  }) => {
    const [source, target] = [await harness.server("shared"), await harness.server("own")];
    const { tables } = await OrganizationMoveContents.open({
      source,
      target,
      settings: {},
      tablesAtOnce: 8,
    });
    return chooseRows({ source, target, tables, changed, compared, tenantIds });
  };

  /** Every partition that is compared, by its recent rows or as a whole. */
  const chosen = async (input: Parameters<typeof choose>[0]) => {
    const { recent, full } = await choose(input);
    return together(recent, full);
  };

  beforeEach(async () => {
    await run(`TRUNCATE TABLE ${TABLE}`);
    await harness.own.command({ query: `TRUNCATE TABLE ${TABLE}` });
    for (const trace of ["t1", "t2"]) await add({ trace });
    await add({ trace: "g1", tenant: "project_guest" });
  });

  /** @scenario "The hold compares every partition where rows of the organization changed" */
  it.each([
    {
      change: "a delete",
      act: () => run(`ALTER TABLE ${TABLE} DELETE WHERE TenantId = 'project_a' AND TraceId = 't2'`),
    },
    {
      change: "a lightweight delete",
      act: () => run(`DELETE FROM ${TABLE} WHERE TenantId = 'project_a' AND TraceId = 't2'`),
    },
    { change: "a new version of a row", act: () => add({ trace: "t1" }) },
    { change: "a row in an old week", act: () => add({ trace: "t3" }) },
    {
      change: "a row with another key and the same time",
      act: () =>
        run(`INSERT INTO ${TABLE} (TenantId, TraceId, OccurredAt, CreatedAt, UpdatedAt)
          SELECT TenantId, 't3', OccurredAt, CreatedAt, UpdatedAt FROM ${TABLE} WHERE TraceId = 't1'`),
    },
    {
      change: "a row that a merge joined to older ones",
      act: async () => {
        await add({ trace: "t3" });
        await merge();
      },
    },
    {
      change: "a delete of another organization",
      act: () => run(`ALTER TABLE ${TABLE} DELETE WHERE TenantId = 'project_guest'`),
    },
    {
      change: "a week that was dropped and that another organization filled again",
      act: async () => {
        await run(`ALTER TABLE ${TABLE} DROP PARTITION ID '${await weekOf({ trace: "t1" })}'`);
        await add({ trace: "g2", tenant: "project_guest" });
      },
    },
  ])(
    "compares the partition of $change",
    async ({ act }) => {
      const week = await weekOf({ trace: "t1" });
      const compared = await compare();
      await act();

      expect(await chosen({ compared })).toEqual(new Map([[TABLE, [week]]]));
    },
    60_000,
  );

  /** @scenario "The hold compares every partition where rows of the organization changed" */
  it("compares the partition of an insert that ended after one with a later number", async () => {
    const compared = await compare();
    const week = await weekOf({ trace: "t1" });
    const seen = compared.seen.source.tables.get(TABLE)?.get(week)?.parts ?? [];
    const second = seen.toSorted(([left], [right]) => left - right)[1];
    // As the parts were while the second insert, of the trace t2, had not ended.
    const parts = seen.filter((part) => part !== second);
    const byReplica = new Map();
    const tables = new Map([[TABLE, new Map([[week, { parts, byReplica, mutation: 0 }]])]]);
    const source = { tables, changing: new Set<string>() };

    expect(seen).toHaveLength(3);
    expect(await chosen({ compared: { ...compared, seen: { ...compared.seen, source } } })).toEqual(
      new Map([[TABLE, [week]]]),
    );
  }, 60_000);

  /** One row of a trace of three weeks ago, written now. */
  const addNow = ({ into, trace }: { into: MoveHarness["own"]; trace: string }) =>
    into.command({
      query: `INSERT INTO ${TABLE} (TenantId, TraceId, OccurredAt, CreatedAt, UpdatedAt)
        SELECT 'project_a', '${trace}', now64(3) - toIntervalHour(${OLD}), now64(3), now64(3)`,
    });

  /** @scenario "The hold compares a whole week where its recent rows do not tell enough" */
  it.each([
    { reason: "nothing but recent rows", act: async () => undefined, isFull: false },
    {
      reason: "a delete on the old server",
      act: () => run(`ALTER TABLE ${TABLE} DELETE WHERE TenantId = 'project_a' AND TraceId = 't2'`),
      isFull: true,
    },
    {
      reason: "a delete on the new server",
      act: () =>
        harness.own.command({
          query: `ALTER TABLE ${TABLE} DELETE WHERE TraceId = 't1'`,
          clickhouse_settings: { mutations_sync: "2" },
        }),
      isFull: true,
    },
    {
      reason: "a row that says it is older",
      act: () => add({ trace: "t4" }),
      isFull: true,
    },
  ])(
    "compares the week by its recent rows or as a whole after $reason",
    async ({ act, isFull }) => {
      await add({ into: harness.own, trace: "t1" });
      const week = await weekOf({ trace: "t1" });
      const compared = await compare();
      await addNow({ into: harness.shared, trace: "t3" });
      await act();
      const { recent, full } = await choose({ compared });

      const named = new Map([[TABLE, [week]]]);
      expect({ recent, full }).toEqual({
        recent: isFull ? new Map() : named,
        full: isFull ? named : new Map(),
      });
    },
    60_000,
  );

  /** @scenario "The hold compares a whole week where its recent rows do not tell enough" */
  it.each([
    { what: "its older rows differed", name: "differing", isFull: true },
    { what: "only its recent rows differed", name: "onlyLately", isFull: false },
  ] as const)(
    "chooses between a whole week and its recent rows where $what",
    async ({ name, isFull }) => {
      const week = await weekOf({ trace: "t1" });
      const compared = { ...(await compare()), [name]: new Map([[TABLE, [week]]]) };
      const unwritten = await choose({ compared });
      await addNow({ into: harness.shared, trace: "t3" });
      const written = await choose({ compared });

      // A difference that no later insert explains is one of the whole week.
      expect(unwritten.full).toEqual(new Map([[TABLE, [week]]]));
      expect(written[isFull ? "full" : "recent"]).toEqual(new Map([[TABLE, [week]]]));
      expect(written[isFull ? "recent" : "full"]).toEqual(new Map());
    },
    60_000,
  );

  /** @scenario "The hold compares a whole week where its recent rows do not tell enough" */
  it.each([
    { what: "does not say when a row was written", name: "gateway_spend" },
    { what: "sums its rows", name: "trace_analytics_rollup" },
  ])(
    "compares every row of a partition of a table that $what",
    async ({ name }) => {
      const compared = await compare();
      const table = (await harness.tablesTheAppWrites()).find((each) => each.name === name);
      if (table === undefined) throw new Error(`No table ${name}`);
      await harness.shared.command(
        harness.madeUpInsertOf({ table })({ into: name, tenant: "project_a" }),
      );
      const { recent, full } = await choose({ compared });

      expect([...recent.keys()]).not.toContain(name);
      expect([...full.keys()]).toContain(name);
    },
    60_000,
  );

  /** @scenario "The hold does not compare what did not change for the organization" */
  it.each([
    { event: "a merge", act: merge },
    {
      event: "a write of another organization",
      act: () => add({ trace: "g2", tenant: "project_guest" }),
    },
  ])(
    "does not compare a partition after $event",
    async ({ act }) => {
      const compared = await compare();
      await act();

      expect(await chosen({ compared })).toEqual(new Map());
    },
    60_000,
  );

  /** @scenario "Where the parts do not tell what changed, the hold compares every recent partition" */
  it("compares every recent partition where the parts do not tell", async () => {
    const differing = new Map([["stored_spans", ["202603"]]]);
    const compared = { ...(await compare()), differing };
    const changed = new Map([
      [TABLE, ["202601"]],
      ["trace_analytics_rollup", ["202602"]],
    ]);

    expect(await chosen({ compared, changed })).toEqual(differing);
    expect(await chosen({ compared, changed, tenantIds: [...OURS, "project_new"] })).toEqual(
      new Map([...changed, ...differing]),
    );
  }, 60_000);

  /** @scenario "Where the parts do not tell what changed, the hold compares every recent partition" */
  it("compares every recent partition of a table where a delete still runs", async () => {
    await run(`SYSTEM STOP MERGES ${TABLE}`);
    try {
      await harness.remove({ from: harness.shared, trace: "g1" });
      const compared = await compare();
      const changed = new Map([[TABLE, ["202601"]]]);

      expect([...compared.seen.source.changing]).toEqual([TABLE]);
      expect(await chosen({ compared, changed })).toEqual(changed);
    } finally {
      await run(`SYSTEM START MERGES ${TABLE}`);
    }
  }, 60_000);
});

describe.skipIf(!HAS_CLICKHOUSE)("given a move that is about to hold the writes", () => {
  let harness: MoveHarness;

  beforeEach(async () => {
    harness = await MoveHarness.open({ tables: A_TABLE_OF_EACH_KIND });
    for (const trace of ["t1", "t2"]) {
      await harness.add({ into: harness.shared, trace, hoursAgo: OLD });
    }
  }, 180_000);
  afterEach(() => harness.close(), 60_000);

  const versionsOn = (which: "shared" | "own") =>
    rowsOf<{ trace: string; version: string }>({
      client: harness[which],
      query: `SELECT TraceId AS trace, toString(UpdatedAt) AS version FROM ${TABLE} FINAL
        WHERE TenantId = 'project_a' ORDER BY trace`,
      params: {},
    });

  let held: (PartitionsByTable | undefined)[] = [];

  /** @scenario "A change in an old week during the hold is not lost" */
  it.each([
    { change: "a new row", trace: "t3", rows: 3 },
    { change: "a new version of a row", trace: "t1", rows: 2 },
  ])(
    "copies $change with an old write time, and compares all of its week",
    async ({ trace, rows }) => {
      const compared: (PartitionsByTable | undefined)[] = [];
      const driver = await harness.driver({
        direction: "out",
        onContents: (contents) => {
          const read = contents.differences.bind(contents);
          contents.differences = async (input) => {
            compared.push(input.partitions);
            return read(input);
          };
        },
        afterStep: async (step: MoveStep) => {
          if (step === "held") {
            await harness.add({ into: harness.shared, trace, hoursAgo: OLD - 1 });
            compared.length = 0;
          }
          if (step === "last copy") held = [...compared];
        },
      });
      await driver.run();

      expect(held).toEqual([new Map([[TABLE, [expect.any(String)]]])]);
      expect(await versionsOn("own")).toHaveLength(rows);
      expect(await versionsOn("own")).toEqual(await versionsOn("shared"));
    },
    180_000,
  );

  /** @scenario "A row the last copy does not bring over opens the writes again" */
  it("finds a row that is not on the new server any more, and copies its week again", async () => {
    let isLost = false;
    const driver = await harness.driver({
      direction: "out",
      timing: { holdAgainAfterMs: 100 },
      afterStep: async (step: MoveStep) => {
        if (step !== "held" || isLost) return;
        isLost = true;
        await harness.own.command({
          query: `ALTER TABLE ${TABLE} DELETE WHERE TraceId = 't1'`,
          clickhouse_settings: { mutations_sync: "2" },
        });
      },
    });
    await driver.run();

    expect(harness.said).toContainEqual(
      expect.stringMatching(/tries again: the servers differ in trace_summaries/),
    );
    expect(await versionsOn("own")).toEqual(await versionsOn("shared"));
  }, 180_000);

  /** @scenario "The estimate counts the partitions written in the last minutes" */
  it("expects the hold to compare the week that the organization writes to", async () => {
    const { shared, said } = harness;
    const { recordCopied } = harness.ledger;
    harness.ledger.recordCopied = async (input) => {
      await recordCopied(input);
      await harness.add({ into: shared, trace: "t3", hoursAgo: 0 });
      await harness.add({ into: shared, trace: "g1", tenant: "project_guest", hoursAgo: 24 * 60 });
    };
    await (await harness.driver({ direction: "out" })).run();

    expect(said).toContainEqual(
      expect.stringMatching(
        /comparing every replica in 1 partitions by their latest rows and 0 in/,
      ),
    );
  }, 180_000);
});
