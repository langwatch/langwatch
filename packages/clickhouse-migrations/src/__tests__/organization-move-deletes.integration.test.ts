/** @vitest-environment node */

/**
 * Deletes a server forgets while an organization moves: each keeps so many finished ones a table.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { nowInstant } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { rowsOf } from "../organization-copy.replicas.ts";
import { HAS_CLICKHOUSE, MoveHarness } from "./support/organization-move.harness.ts";

const DELETED = ["d1", "d2", "d3", "d4", "d5"];

type Client = MoveHarness["own"];

const remembers = ({ on, kept }: { on: Client; kept: number }) =>
  on.command({
    query: `ALTER TABLE trace_summaries MODIFY SETTING finished_mutations_to_keep = ${kept}`,
  });

/** How many finished deletes each table with such a setting of its own keeps. */
async function keptBy({ client }: { client: Client }): Promise<Record<string, number>> {
  const rows = await rowsOf<{ name: string; kept: number }>({
    client,
    query: `SELECT name, toUInt32OrZero(extract(engine_full, 'finished_mutations_to_keep = ([0-9]+)')) AS kept
      FROM system.tables WHERE database = currentDatabase() AND kept > 0`,
    params: {},
  });
  return Object.fromEntries(rows.map(({ name, kept }) => [name, kept]));
}

describe.skipIf(!HAS_CLICKHOUSE)("given a table that remembers few finished deletes", () => {
  let harness: MoveHarness;

  beforeEach(async () => {
    harness = await MoveHarness.open();
    for (const trace of ["t1", ...DELETED]) await harness.add({ into: harness.shared, trace });
  }, 180_000);

  afterEach(() => harness.close(), 60_000);

  const removeAll = async (from: Client) => {
    for (const trace of DELETED) await harness.remove({ from, trace });
  };

  /** @scenario "A move back repeats more deletes than its server usually remembers" */
  it("has it remember all of them while the organization moves back", async () => {
    const { shared, own } = harness;
    await (await harness.driver({ direction: "out" })).run();
    const keptAfterOut = [await keptBy({ client: shared }), await keptBy({ client: own })];
    await remembers({ on: own, kept: 2 });
    const back = await harness.driver({
      direction: "back",
      afterStep: async (step) => {
        if (step === "copied") await removeAll(own);
      },
    });
    await back.run();

    expect(keptAfterOut).toEqual([{}, {}]);
    expect(await keptBy({ client: own })).toMatchObject({ trace_summaries: 1_000 });
    expect(await keptBy({ client: shared })).toEqual({});
    expect(await harness.tracesOn(shared)).toEqual(["t1"]);
    expect(harness.said).toContain("Repeated 5 deletes and updates on the target");
  }, 180_000);

  /** @scenario "A table that forgot some of its deletes is copied again in full" */
  it("names the table once it forgot some, by the table's own setting", async () => {
    const { shared } = harness;
    await remembers({ on: shared, kept: 1 });
    const server = await harness.server("shared");
    const since = nowInstant();
    await removeAll(shared);
    const read = () => server.mutationsSince({ since, tenantIds: ["project_a"] });
    // A table cleans its list about once a minute.
    await vi.waitFor(
      async () => expect((await read()).mutations.length).toBeLessThan(DELETED.length),
      { timeout: 120_000, interval: 1_000 },
    );

    expect((await read()).incomplete).toEqual(["trace_summaries"]);
  }, 180_000);
});
