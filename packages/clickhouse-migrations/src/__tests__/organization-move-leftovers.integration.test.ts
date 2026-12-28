/** @vitest-environment node */

/**
 * What a move that stopped leaves on a server that does not answer.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { neverAnswer } from "./support/never-answer.ts";
import {
  A_TABLE_OF_EACH_KIND,
  HAS_CLICKHOUSE,
  MoveHarness,
} from "./support/organization-move.harness.ts";

const SERVED_AS_BEFORE = {
  phase: "open",
  writeDatabase: null,
  writeRole: null,
  recordedLabel: null,
};

describe.skipIf(!HAS_CLICKHOUSE)("given a move that stops while a server is away", () => {
  let harness: MoveHarness;

  beforeEach(async () => {
    harness = await MoveHarness.open({ tables: A_TABLE_OF_EACH_KIND });
    await harness.add({ into: harness.shared, trace: "t1" });
  }, 180_000);

  afterEach(() => harness.close(), 60_000);

  /** @scenario "A server that does not answer keeps no lease" */
  it("opens the writes and stops soon when a leftover cannot be dropped, and drops it later", async () => {
    const driver = await harness.driver({
      direction: "out",
      timing: { leftoversWithinMs: 500 },
      afterStep: async (step) => {
        if (step !== "held") return;
        neverAnswer({ client: harness.shared, begins: "DROP DATABASE" });
        throw new Error("the disk is full");
      },
    });

    await expect(driver.run()).rejects.toThrow("the disk is full");
    expect(await harness.ledger.read()).toMatchObject(SERVED_AS_BEFORE);
    expect(harness.said.slice(-2)).toEqual([
      "Opened again on the server it was on",
      expect.stringMatching(/^Leftovers of this try may stay until the next run: waited \d+ s for/),
    ]);
    await (await harness.driver({ direction: "out" })).run();
    expect(await harness.moveDatabases()).toEqual([]);
  }, 180_000);

  /** @scenario "A server that does not answer after the switch keeps no lease" */
  it("ends soon when the way of a move that switched cannot be dropped", async () => {
    const driver = await harness.driver({
      direction: "out",
      timing: { leftoversWithinMs: 500 },
      copyOf: ({ copy }) => ({
        plan: () => copy.plan(),
        copy: (hooks) => copy.copy(hooks),
        addLacking: (input) => copy.addLacking(input),
        countLacking: (input) => copy.countLacking(input),
        dropReturned: (input) => copy.dropReturned(input),
        dropHelperTables: () => new Promise(() => undefined),
      }),
    });

    expect(await driver.run()).toMatchObject({ late: [] });
    expect(harness.said.at(-1)).toMatch(
      /^Leftovers of the move may stay until it runs again: waited \d+ s for/,
    );
    expect(await harness.ledger.read()).toMatchObject({ recordedLabel: "acme", phase: "open" });
  }, 180_000);
});
