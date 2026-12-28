/** @vitest-environment node */

/**
 * Rows that reach the old server after an organization left it.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { nowInstant } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { rowsOf } from "../organization-copy.replicas.ts";
import {
  A_TABLE_OF_EACH_KIND,
  HAS_CLICKHOUSE,
  MoveHarness,
} from "./support/organization-move.harness.ts";

const LATE_WATCHED = { watchLateMs: 200 };

describe.skipIf(!HAS_CLICKHOUSE)("given an organization that leaves the shared server", () => {
  let harness: MoveHarness;

  beforeEach(async () => {
    harness = await MoveHarness.open({ tables: A_TABLE_OF_EACH_KIND });
    for (const trace of ["t1", "t2"]) await harness.add({ into: harness.shared, trace });
    await harness.add({ into: harness.shared, trace: "g1", tenant: "project_globex" });
  }, 180_000);

  afterEach(() => harness.close(), 60_000);

  /** Right after the switch the new server changes and deletes rows, and the old one gets some. */
  const writeAfterTheSwitch = async () => {
    const { shared, own } = harness;
    // The merge leaves only the changed row of t2, so the old server alone has the one before it.
    await own.command({
      query: `INSERT INTO trace_summaries (TenantId, TraceId, OccurredAt, CreatedAt, UpdatedAt)
        SELECT TenantId, TraceId, OccurredAt, CreatedAt, now64(3) FROM trace_summaries WHERE TraceId = 't2'`,
    });
    await own.command({ query: "OPTIMIZE TABLE trace_summaries FINAL" });
    await harness.remove({ from: own, trace: "t1" });
    await own.command({
      query: "DELETE FROM trace_summaries WHERE TenantId = 'project_a' AND TraceId = 'late 2'",
    });
    await harness.add({ into: shared, trace: "late 1" });
    await harness.add({ into: shared, trace: "late 2" });
    await harness.add({ into: shared, trace: "g2", tenant: "project_globex" });
  };

  /** @scenario "A row written to the old server after the switch is brought over" */
  it.each([
    ["reads the old server", false],
    ["is sent the rows", true],
  ])(
    "adds the late row where the new server %s, and no deleted one",
    async (_how, push) => {
      const driver = await harness.driver({
        direction: "out",
        push,
        timing: LATE_WATCHED,
        afterStep: async (step) => {
          if (step === "switched") await writeAfterTheSwitch();
        },
      });
      const { late } = await driver.run();

      expect(late).toEqual([]);
      expect(await harness.tracesOn(harness.own)).toEqual(["late 1", "t2"]);
      expect(harness.said).toContain("Late rows brought over: trace_summaries 1");
    },
    180_000,
  );

  /** @scenario "A run after a driver that died at the switch brings the late rows over" */
  it("brings them over by a second run, once", async () => {
    await harness.dieAfter({ direction: "out", step: "switched" });
    await writeAfterTheSwitch();
    const again = async () => (await harness.driver({ direction: "out" })).run();
    const outcomes = [await again(), await again()];

    expect(outcomes).toMatchObject([
      { late: [], isLateWatched: true },
      { late: [], isLateWatched: true },
    ]);
    expect(await harness.tracesOn(harness.own)).toEqual(["late 1", "t2"]);
    expect(harness.said.filter((line) => line.startsWith("Late rows brought over"))).toEqual([
      "Late rows brought over: trace_summaries 1",
    ]);
  }, 180_000);

  /** @scenario "A late change that no added row brings over is reported" */
  it("names a late count and a late delete, and changes neither table", async () => {
    const { shared, own } = harness;
    const driver = await harness.driver({
      direction: "out",
      timing: LATE_WATCHED,
      afterStep: async (step) => {
        if (step !== "switched") return;
        await harness.remove({ from: shared, trace: "t1" });
        await shared.command({
          query: `INSERT INTO trace_analytics_rollup (TenantId, BucketStart, Model, SpanType, SpanCount)
            SELECT 'project_a', toStartOfHour(now64(3)), 'gpt', 'llm', 3`,
        });
      },
    });
    const { late } = await driver.run();

    expect(late).toHaveLength(2);
    expect(late).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ table: "trace_summaries", sourceRows: 1, targetRows: 2 }),
        expect.objectContaining({ table: "trace_analytics_rollup" }),
      ]),
    );
    expect(await harness.tracesOn(own)).toEqual(["t1", "t2"]);
    const query = "SELECT toUInt32(count()) AS rows FROM trace_analytics_rollup";
    expect(await rowsOf({ client: own, query, params: {} })).toEqual([{ rows: 0 }]);
  }, 180_000);

  /** @scenario "A row deleted on the new server while late rows are added stays deleted" */
  it.each([
    ["reads the old server", false],
    ["is sent the rows", true],
  ])(
    "takes back only the deleted row where the new server %s",
    async (_how, push) => {
      const { shared, own } = harness;
      const driver = await harness.driver({
        direction: "out",
        push,
        timing: LATE_WATCHED,
        afterStep: async (step) => {
          if (step !== "switched") return;
          for (const trace of ["late 1", "late 2"]) await harness.add({ into: shared, trace });
        },
        copyOf: ({ request, copy }) => ({
          plan: () => copy.plan(),
          copy: (hooks) => copy.copy(hooks),
          addLacking: async (input) => {
            if (request.kind === "late") await harness.remove({ from: own, trace: "late 1" });
            return copy.addLacking(input);
          },
          countLacking: (input) => copy.countLacking(input),
          dropReturned: (input) => copy.dropReturned(input),
          dropHelperTables: () => copy.dropHelperTables(),
        }),
      });
      const { late } = await driver.run();

      expect(late).toEqual([]);
      expect(await harness.tracesOn(own)).toEqual(["late 2", "t1", "t2"]);
    },
    180_000,
  );

  /** @scenario "A late row does not hide a late delete" */
  it("names a table with a late delete, though it brought its late row over", async () => {
    const { shared, own } = harness;
    const driver = await harness.driver({
      direction: "out",
      timing: LATE_WATCHED,
      afterStep: async (step) => {
        if (step !== "switched") return;
        await harness.remove({ from: shared, trace: "t1" });
        await harness.add({ into: shared, trace: "t3" });
      },
    });
    const { late } = await driver.run();

    expect(late).toMatchObject([{ table: "trace_summaries" }]);
    expect(await harness.tracesOn(own)).toEqual(["t1", "t2", "t3"]);
  }, 180_000);

  /** @scenario "A row that arrives while the driver works after the switch is late as well" */
  it("brings over a row of the start of a long step after the switch", async () => {
    const { shared, own, ledger } = harness;
    const driver = await harness.driver({
      direction: "out",
      timing: LATE_WATCHED,
      afterStep: async (step) => {
        if (step !== "switched") return;
        await harness.add({ into: shared, trace: "late 1" });
        ledger.now = async () => nowInstant().add({ minutes: 20 });
      },
    });
    const { late } = await driver.run();

    expect(late).toEqual([]);
    expect(await harness.tracesOn(own)).toEqual(["late 1", "t1", "t2"]);
  }, 180_000);

  /** @scenario "A run after a driver that died at the switch names a late delete" */
  it("names a late delete in a second run", async () => {
    const { shared, own } = harness;
    await harness.dieAfter({ direction: "out", step: "switched" });
    await harness.remove({ from: shared, trace: "t1" });
    const outcome = await (await harness.driver({ direction: "out" })).run();

    expect(outcome).toMatchObject({ unchecked: ["trace_summaries"], isLateWatched: true });
    expect(await harness.tracesOn(own)).toEqual(["t1", "t2"]);
  }, 180_000);

  /** @scenario "A delete of one partition on the new server keeps late rows of its table out" */
  it("adds no row to a table with a delete of one partition", async () => {
    const { shared, own } = harness;
    const driver = await harness.driver({
      direction: "out",
      timing: LATE_WATCHED,
      afterStep: async (step) => {
        if (step !== "switched") return;
        const query = "SELECT any(_partition_id) AS id FROM trace_summaries";
        const [partition] = await rowsOf<{ id: string }>({ client: own, query, params: {} });
        await own.command({
          query: `ALTER TABLE trace_summaries DELETE IN PARTITION ID '${partition?.id}' WHERE TenantId = 'project_a' AND TraceId = 'late 1'`,
        });
        await harness.add({ into: shared, trace: "late 2" });
      },
    });
    const { late } = await driver.run();

    expect(late).toMatchObject([{ table: "trace_summaries" }]);
    expect(await harness.tracesOn(own)).toEqual(["t1", "t2"]);
  }, 180_000);
});
