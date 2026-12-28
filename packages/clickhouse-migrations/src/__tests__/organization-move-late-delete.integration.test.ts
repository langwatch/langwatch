/** @vitest-environment node */

/**
 * Deletes on the old server after an organization left it, and work after the switch that
 * ends early.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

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

  /** @scenario "A late delete of the last rows of a week is reported" */
  it.each([
    ["alone", []],
    ["beside a late row", ["t3"]],
  ])(
    "names the week whose only row was deleted late, %s",
    async (_how, arriving) => {
      const { shared, own } = harness;
      await harness.add({ into: shared, trace: "old", hoursAgo: 21 * 24 });
      const driver = await harness.driver({
        direction: "out",
        timing: LATE_WATCHED,
        afterStep: async (step) => {
          if (step !== "switched") return;
          await harness.remove({ from: shared, trace: "old" });
          for (const trace of arriving) await harness.add({ into: shared, trace });
        },
      });
      const { late, unchecked } = await driver.run();

      const emptied = { table: "trace_summaries", sourceRows: 0, targetRows: 1 };
      expect(late).toEqual(expect.arrayContaining([expect.objectContaining(emptied)]));
      expect(unchecked).toEqual([]);
      expect(await harness.tracesOn(own)).toEqual(["old", "t1", "t2", ...arriving]);
    },
    180_000,
  );

  /** @scenario "A late delete of the last rows of a week is reported" */
  it("names no week whose only row was deleted before the switch", async () => {
    const { shared, own } = harness;
    await harness.add({ into: shared, trace: "old", hoursAgo: 21 * 24 });
    const driver = await harness.driver({
      direction: "out",
      timing: LATE_WATCHED,
      afterStep: async (step) => {
        if (step !== "held") return;
        await harness.remove({ from: shared, trace: "old" });
      },
    });
    const outcome = await driver.run();

    expect(outcome).toMatchObject({ late: [], isLateWatched: true });
    expect(await harness.tracesOn(own)).toEqual(["t1", "t2"]);
  }, 180_000);

  /** @scenario "A deleted row that came back is deleted again after a failure" */
  it.each([
    ["in the same run", { finds: true, first: ["late 2", "t1", "t2"] }],
    ["in the next run", { finds: false, first: ["late 1", "late 2", "t1", "t2"] }],
  ])(
    "takes the deleted row back %s, where the wait for the replicas fails",
    async (_when, { finds, first }) => {
      const { shared, own } = harness;
      const driver = await harness.driver({
        direction: "out",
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
            await copy.addLacking(input);
            throw new Error("Not every replica has the rows");
          },
          // A replica that is behind does not show the row that came back.
          countLacking: (input) => copy.countLacking(input),
          dropReturned: async (input) => (finds ? copy.dropReturned(input) : undefined),
          dropHelperTables: () => copy.dropHelperTables(),
        }),
      });
      await expect(driver.run()).rejects.toThrow("Not every replica has the rows");
      const afterFirst = await harness.tracesOn(own);
      const outcome = await (await harness.driver({ direction: "out" })).run();

      expect(afterFirst).toEqual(first);
      expect(outcome).toMatchObject({ unchecked: [], isLateWatched: true });
      expect(await harness.tracesOn(own)).toEqual(["late 2", "t1", "t2"]);
    },
    180_000,
  );

  /** @scenario "A row stored again before the organization left is kept on the way back" */
  it.each([{ dies: false }, { dies: true }])(
    "keeps a row that was stored again after a delete, where the driver dies: $dies",
    async ({ dies }) => {
      const { shared, own } = harness;
      await harness.remove({ from: shared, trace: "t1" });
      await harness.add({ into: shared, trace: "t1" });
      await (await harness.driver({ direction: "out" })).run();
      if (dies) {
        await harness.dieAfter({ direction: "back", step: "switched" });
        await harness.add({ into: own, trace: "late 1" });
      }
      const driver = await harness.driver({
        direction: "back",
        timing: LATE_WATCHED,
        afterStep: async (step) => {
          if (step === "switched") await harness.add({ into: own, trace: "late 1" });
        },
      });
      await driver.run();

      expect(await harness.tracesOn(shared)).toEqual(["g1", "late 1", "t1", "t2"]);
    },
    180_000,
  );

  /** @scenario "Deletes the old server no longer remembers are not passed over" */
  it("names a table that forgot deletes in a second run", async () => {
    const { shared } = harness;
    await harness.dieAfter({ direction: "out", step: "switched" });
    await shared.command({
      query: "ALTER TABLE trace_summaries MODIFY SETTING finished_mutations_to_keep = 1",
    });
    // Deletes of another organization alone, as many as the server remembers.
    for (const trace of ["g1", "g2"]) {
      await shared.command({
        query: `ALTER TABLE trace_summaries DELETE WHERE TenantId = 'project_globex' AND TraceId = '${trace}'`,
        clickhouse_settings: { mutations_sync: "2" },
      });
    }
    const outcome = await (await harness.driver({ direction: "out" })).run();

    expect(outcome).toMatchObject({ unchecked: ["trace_summaries"], isLateWatched: true });
  }, 180_000);

  /** @scenario "A move that loses the upgrade lease after the switch says that it switched" */
  it("says that the organization is switched when the lease is lost afterwards", async () => {
    const { shared } = harness;
    const lease = new AbortController();
    const driver = await harness.driver({
      direction: "out",
      timing: LATE_WATCHED,
      signal: lease.signal,
      afterStep: async (step) => {
        if (step === "switched") await harness.add({ into: shared, trace: "late 1" });
      },
      copyOf: ({ request, copy }) => ({
        plan: () => copy.plan(),
        copy: (hooks) => copy.copy(hooks),
        addLacking: async (input) => {
          if (request.kind === "late") lease.abort(new Error("another run took it"));
          return copy.addLacking(input);
        },
        countLacking: (input) => copy.countLacking(input),
        dropReturned: (input) => copy.dropReturned(input),
        dropHelperTables: () => copy.dropHelperTables(),
      }),
    });

    await expect(driver.run()).rejects.toMatchObject({ code: "organization_move_unfinished" });
    expect(await harness.ledger.read()).toMatchObject({ recordedLabel: "acme", phase: "open" });
  }, 180_000);
});
