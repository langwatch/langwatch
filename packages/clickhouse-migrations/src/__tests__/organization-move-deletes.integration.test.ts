/** @vitest-environment node */

/**
 * Deletes a server forgets while an organization moves: each keeps so many finished ones a table.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { nowInstant } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  A_TABLE_OF_EACH_KIND,
  HAS_CLICKHOUSE,
  MoveHarness,
} from "./support/organization-move.harness.ts";

const DELETED = ["d1", "d2", "d3", "d4", "d5"];

describe.skipIf(!HAS_CLICKHOUSE)("given a table that remembers few finished deletes", () => {
  let harness: MoveHarness;

  beforeEach(async () => {
    harness = await MoveHarness.open({ tables: A_TABLE_OF_EACH_KIND });
    for (const trace of ["t1", ...DELETED]) await harness.add({ into: harness.shared, trace });
  }, 180_000);

  afterEach(() => harness.close(), 60_000);

  /** @scenario "A table that forgot some of its deletes is copied again in full" */
  it("names the table once it forgot some, by the table's own setting", async () => {
    const { shared } = harness;
    await shared.command({
      query: "ALTER TABLE trace_summaries MODIFY SETTING finished_mutations_to_keep = 1",
    });
    const server = await harness.server("shared");
    const since = nowInstant();
    for (const trace of DELETED) await harness.remove({ from: shared, trace });
    const read = () => server.mutationsSince({ since, tenantIds: ["project_a"] });
    // A table cleans its list about once a minute.
    await vi.waitFor(
      async () => expect((await read()).mutations.length).toBeLessThan(DELETED.length),
      { timeout: 120_000, interval: 1_000 },
    );

    expect((await read()).incomplete).toEqual(["trace_summaries"]);
  }, 180_000);
});
