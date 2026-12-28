/** @vitest-environment node */

/**
 * The last step of a move: the rows the old server has and the new one lacks.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  A_TABLE_OF_EACH_KIND,
  HAS_CLICKHOUSE,
  MoveHarness,
} from "./support/organization-move.harness.ts";

const LATE_WATCHED = { watchLateMs: 200 };

describe.skipIf(!HAS_CLICKHOUSE)("given a move at its end", () => {
  let harness: MoveHarness;

  beforeEach(async () => {
    harness = await MoveHarness.open({ tables: A_TABLE_OF_EACH_KIND });
    for (const trace of ["t1", "t2"]) await harness.add({ into: harness.shared, trace });
  }, 180_000);

  afterEach(() => harness.close(), 60_000);

  /** @scenario "A move that lost rows names them and fails" */
  it("names a row that its own late step deleted, and brings it over in the next run", async () => {
    const { shared, own } = harness;
    const losing = await harness.driver({
      direction: "out",
      timing: LATE_WATCHED,
      afterStep: async (step) => {
        if (step === "switched") await harness.add({ into: shared, trace: "late 1" });
      },
      copyOf: ({ copy }) => ({
        plan: () => copy.plan(),
        copy: (hooks) => copy.copy(hooks),
        addLacking: async (input) => {
          const added = await copy.addLacking(input);
          await own.command({
            query: `ALTER TABLE trace_summaries DELETE WHERE TenantId = 'project_a' AND TraceId = 't1' AND 'langwatch organization copy' != ''`,
            clickhouse_settings: { mutations_sync: "2" },
          });
          return added;
        },
        countLacking: (input) => copy.countLacking(input),
        dropReturned: (input) => copy.dropReturned(input),
        dropHelperTables: () => copy.dropHelperTables(),
      }),
    });
    const lost = await losing.run();
    const again = await (await harness.driver({ direction: "out" })).run();

    expect(lost.missing).toEqual([{ table: "trace_summaries", rows: 1 }]);
    expect(harness.said).toContain("Missing on the new server: trace_summaries 1");
    expect(again.missing).toEqual([]);
    expect(await harness.tracesOn(own)).toEqual(["late 1", "t1", "t2"]);
  }, 180_000);

  /** @scenario "A row the app deleted on the new server is not missing" */
  it("does not miss a row that the app deleted on the new server", async () => {
    const { own } = harness;
    const driver = await harness.driver({
      direction: "out",
      timing: { watchLateMs: 1_500 },
      afterStep: async (step) => {
        if (step === "switched") await harness.remove({ from: own, trace: "t1" });
      },
    });
    const { missing, unchecked } = await driver.run();

    expect({ missing, unchecked }).toEqual({ missing: [], unchecked: [] });
    expect(harness.said).toContain("Deleted on the new server since the switch: trace_summaries 1");
    expect(await harness.tracesOn(own)).toEqual(["t2"]);
  }, 180_000);
});
