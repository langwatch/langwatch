/**
 * Organizations that go on deleting rows while one of them moves.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 * @vitest-environment node
 */
import { setTimeout } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { rowsOf } from "../organization-copy.replicas.ts";
import type { OrganizationMoveContents } from "../organization-move.contents.ts";
import type { MoveStep } from "../organization-move.ts";
import {
  A_TABLE_OF_EACH_KIND,
  HAS_CLICKHOUSE,
  MoveHarness,
} from "./support/organization-move.harness.ts";

const ALSO_WRITTEN = ["coding_agent_sessions", "experiment_runs", "simulation_runs"];
/** A move begins no hold that it expects to take more than 5.6 of these 8 seconds. */
const SHORT_HOLD = { maxHoldMs: 8_000 };
const TOO_LONG_MS = 6_500;
const TABLE = "trace_summaries";
const OTHER = "project_globex";
const HOURS = 24 * 21;

describe.skipIf(!HAS_CLICKHOUSE)("given organizations that delete rows all the time", () => {
  let harness: MoveHarness;

  beforeEach(async () => {
    harness = await MoveHarness.open({ tables: [...A_TABLE_OF_EACH_KIND, ...ALSO_WRITTEN] });
    for (let n = 0; n < 16; n += 1) {
      await harness.add({ into: harness.shared, trace: `t${n}`, hoursAgo: HOURS });
    }
  }, 180_000);
  afterEach(() => harness.close(), 60_000);

  const estimates = () => harness.said.filter((line) => line.startsWith("Writes are expected"));

  /** Runs `act` after each trial of the hold with the number of the trial, until writes wait. */
  const afterEachTrial = (act: (trial: number) => Promise<unknown>) => {
    let trials = 0;
    let isHeld = false;
    return {
      onContents: (contents: OrganizationMoveContents) => {
        const read = contents.differences.bind(contents);
        contents.differences = async (input) => {
          const found = await read(input);
          if (input.partitions !== undefined && !isHeld) await act((trials += 1));
          return found;
        };
      },
      afterStep: async (step: MoveStep) => {
        if (step === "held") isHeld = true;
      },
    };
  };

  /** @scenario "Deletes that never stop do not stop the move" */
  it.each(["out", "back"] as const)(
    "switches %s an organization with a delete after each estimate",
    async (direction) => {
      const { shared, own } = harness;
      if (direction === "back") await (await harness.driver({ direction: "out" })).run();
      harness.said.length = 0;
      const from = direction === "out" ? shared : own;
      const driver = await harness.driver({
        direction,
        ...afterEachTrial((trial) => harness.remove({ from, trace: `t${trial}` })),
      });
      await driver.run();

      expect(estimates()).toEqual([
        expect.stringMatching(/and 0 in full/),
        expect.stringMatching(/and 1 in full/),
      ]);
      expect(harness.said.filter((line) => line.startsWith("Writes run again"))).toEqual([]);
      expect(await harness.tracesOn(own)).toEqual(await harness.tracesOn(shared));
      expect(await harness.tracesOn(from)).toHaveLength(14);
    },
    180_000,
  );

  /** @scenario "A delete that takes long makes another estimate, though its week is counted" */
  it("estimates the hold again after a delete that took longer than the hold has left", async () => {
    const { shared, own } = harness;
    const driver = await harness.driver({
      direction: "out",
      timing: SHORT_HOLD,
      ...afterEachTrial(async (trial) => {
        if (trial > 2) return;
        if (trial === 2) await shared.command({ query: `SYSTEM STOP MERGES ${TABLE}` });
        await harness.remove({ from: shared, trace: `t${trial}` });
        if (trial === 2) {
          void setTimeout(TOO_LONG_MS).then(() =>
            shared.command({ query: `SYSTEM START MERGES ${TABLE}` }),
          );
        }
      }),
    });
    await driver.run();

    expect(estimates()).toEqual([
      expect.stringMatching(/and 0 in full/),
      expect.stringMatching(/and 1 in full/),
      expect.stringMatching(/and 1 in full/),
    ]);
    expect(await harness.tracesOn(own)).toEqual(await harness.tracesOn(shared));
  }, 180_000);

  /** Tables with rows of another organization, and its delete from one of them. */
  const tablesOfAnother = async () => {
    const { shared } = harness;
    const compared = await rowsOf<{ name: string }>({
      client: shared,
      query: `SELECT name FROM system.tables WHERE database = currentDatabase()
        AND name IN ('stored_spans', 'event_log', 'coding_agent_sessions', 'evaluation_runs',
          'simulation_runs', 'experiment_runs') ORDER BY name`,
      params: {},
    });
    const tables = (await harness.tablesTheAppWrites()).filter(({ name }) =>
      compared.some((each) => each.name === name),
    );
    for (const table of tables) {
      await shared.command(harness.madeUpInsertOf({ table })({ into: table.name, tenant: OTHER }));
    }
    const removeFrom = (table: string) =>
      shared.command({
        query: `ALTER TABLE ${table} DELETE WHERE TenantId = '${OTHER}'`,
        clickhouse_settings: { mutations_sync: "2" },
      });
    return { tables, removeFrom };
  };

  /** @scenario "A long estimate after several deletes compares both servers again" */
  it("compares both servers again when the fourth estimate is too long", async () => {
    const { shared, own } = harness;
    const { tables, removeFrom } = await tablesOfAnother();
    const hooks = afterEachTrial(async (trial) => {
      // What the trial takes is what the hold is expected to take.
      if (trial === 4) await setTimeout(TOO_LONG_MS);
      for (const { name } of tables.slice(trial - 1, Math.min(trial, 3))) {
        await removeFrom(name);
      }
    });
    await (await harness.driver({ direction: "out", timing: SHORT_HOLD, ...hooks })).run();

    expect(harness.said).toContainEqual(
      expect.stringMatching(/after a delete: both servers are compared again$/),
    );
    expect(await harness.tracesOn(own)).toEqual(await harness.tracesOn(shared));
  }, 180_000);

  /** @scenario "Deletes in one table after the other are each counted" */
  it("goes on until an estimate counts the deletes of every table", async () => {
    const { shared, own } = harness;
    const { tables, removeFrom } = await tablesOfAnother();
    const hooks = afterEachTrial(async (trial) => {
      for (const { name } of tables.slice(trial - 1, trial)) await removeFrom(name);
    });
    await (await harness.driver({ direction: "out", ...hooks })).run();

    expect(tables).toHaveLength(6);
    expect(estimates()).toHaveLength(7);
    expect(await harness.tracesOn(own)).toEqual(await harness.tracesOn(shared));
  }, 180_000);
});
