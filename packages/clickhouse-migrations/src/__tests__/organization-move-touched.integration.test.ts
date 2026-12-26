/**
 * Which partitions the hold compares, over the tables of the real schema and a real server's parts.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 * @vitest-environment node
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { rowsOf } from "../organization-copy.replicas.ts";
import { OrganizationMoveContents } from "../organization-move.contents.ts";
import {
  type Compared,
  partitionsToCompare,
  type PartitionsByTable,
  partsSeenBy,
} from "../organization-move.touched.ts";
import type { MoveStep } from "../organization-move.ts";
import { HAS_CLICKHOUSE, MoveHarness } from "./support/organization-move.harness.ts";

const TABLE = "trace_summaries";
/** Three weeks ago, in hours. */
const OLD = 24 * 21;
const OURS = ["org_acme", "project_a"];

describe.skipIf(!HAS_CLICKHOUSE)("given two servers that were compared", () => {
  let harness: MoveHarness;

  beforeAll(async () => {
    harness = await MoveHarness.open();
  }, 180_000);
  afterAll(() => harness.close(), 60_000);

  const run = (query: string) =>
    harness.shared.command({ query, clickhouse_settings: { mutations_sync: "2" } });
  const add = (row: { trace: string; tenant?: string }) =>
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

  const compare = async (): Promise<Compared> => ({
    seen: await partsSeenBy({ server: await harness.server("shared") }),
    tenantIds: OURS,
    differing: new Map(),
  });

  const chosen = async ({
    compared,
    changed = new Map(),
    tenantIds = OURS,
  }: {
    compared: Compared;
    changed?: PartitionsByTable;
    tenantIds?: readonly string[];
  }) => {
    const server = await harness.server("shared");
    const { tables } = await OrganizationMoveContents.open({
      source: server,
      target: await harness.server("own"),
      settings: {},
      tablesAtOnce: 8,
    });
    return partitionsToCompare({ server, tables, changed, compared, tenantIds });
  };

  beforeEach(async () => {
    await run(`TRUNCATE TABLE ${TABLE}`);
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
    const seen = compared.seen.tables.get(TABLE)?.get(week)?.parts ?? [];
    const second = seen.toSorted(([left], [right]) => left - right)[1];
    // As the parts were while the second insert, of the trace t2, had not ended.
    const parts = seen.filter((part) => part !== second);
    const tables = new Map([[TABLE, new Map([[week, { parts, mutation: 0 }]])]]);

    expect(seen).toHaveLength(3);
    expect(
      await chosen({ compared: { ...compared, seen: { tables, changing: new Set() } } }),
    ).toEqual(new Map([[TABLE, [week]]]));
  }, 60_000);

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

    expect(await chosen({ compared, changed })).toEqual(
      new Map([["trace_analytics_rollup", ["202602"]], ...differing]),
    );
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

      expect([...compared.seen.changing]).toEqual([TABLE]);
      expect(await chosen({ compared, changed })).toEqual(changed);
    } finally {
      await run(`SYSTEM START MERGES ${TABLE}`);
    }
  }, 60_000);
});

describe.skipIf(!HAS_CLICKHOUSE)("given a move that is about to hold the writes", () => {
  let harness: MoveHarness;

  beforeEach(async () => {
    harness = await MoveHarness.open();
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

  /** @scenario "A change in an old week during the hold is not lost" */
  it.each([
    { change: "a new row", trace: "t3", rows: 3 },
    { change: "a new version of a row", trace: "t1", rows: 2 },
  ])(
    "finds $change with an old write time, and copies its week again",
    async ({ trace, rows }) => {
      let isChanged = false;
      const driver = await harness.driver({
        direction: "out",
        timing: { holdAgainAfterMs: 100 },
        afterStep: async (step: MoveStep) => {
          if (step !== "held" || isChanged) return;
          isChanged = true;
          await harness.add({ into: harness.shared, trace, hoursAgo: OLD - 1 });
        },
      });
      await driver.run();

      expect(harness.said).toContainEqual(
        expect.stringMatching(/tries again: the servers differ in trace_summaries/),
      );
      expect(await versionsOn("own")).toHaveLength(rows);
      expect(await versionsOn("own")).toEqual(await versionsOn("shared"));
    },
    180_000,
  );

  /** @scenario "The estimate counts the partitions written in the last minutes" */
  it("expects the hold to compare the week that the organization writes to", async () => {
    const { shared, said } = harness;
    await harness.add({ into: shared, trace: "g1", tenant: "project_guest", hoursAgo: 24 * 60 });
    await (await harness.driver({ direction: "out" })).run();

    // A view writes each trace to a second table, so both have a week of each organization.
    expect(said).toContainEqual(
      expect.stringMatching(/^Writes are expected.*comparing every replica in 2 partitions/),
    );
  }, 180_000);

  /** @scenario "The last delta says how long the last copy takes" */
  it("counts the time of the last delta for the last copy", async () => {
    const driver = await harness.driver({
      direction: "out",
      copyOf: ({ request: { kind }, copy }) => {
        if (kind !== "last") return copy;
        return {
          plan: async () => {
            await new Promise((resolve) => setTimeout(resolve, 5_000));
            return copy.plan();
          },
          copy: () => copy.copy(),
          addLacking: (input) => copy.addLacking(input),
          dropReturned: (input) => copy.dropReturned(input),
          dropHelperTables: () => copy.dropHelperTables(),
        };
      },
    });
    await driver.run();

    const delta = harness.said.find((line) => line.startsWith("Delta 1")) ?? "";
    const copying = /, copying ([\d.]+ s)\)/.exec(delta)?.[1];
    expect(copying).toBeDefined();
    expect(harness.said).toContainEqual(
      expect.stringMatching(new RegExp(`^Writes are expected.*copying \\d+ tables ${copying},`)),
    );
  }, 180_000);
});
