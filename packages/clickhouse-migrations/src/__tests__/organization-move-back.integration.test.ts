/** @vitest-environment node */

/**
 * One organization moved back to the server it left, which still has its old rows.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { rowsOf } from "../organization-copy.replicas.ts";
import {
  A_TABLE_OF_EACH_KIND,
  HAS_CLICKHOUSE,
  MoveHarness,
} from "./support/organization-move.harness.ts";

const FOUR_WEEKS_AGO = 24 * 28;

describe.skipIf(!HAS_CLICKHOUSE)("given an organization that moved to its own server", () => {
  let harness: MoveHarness;
  /** The deletes the move back sent to a live table of the shared server, helper tables aside. */
  let deletes: { query: string; partitions: unknown }[];

  const moveBack = async () => {
    const sent = vi.spyOn(harness.shared, "command");
    await (await harness.driver({ direction: "back" })).run();
    deletes = sent.mock.calls
      .map(([{ query, query_params: params }]) => ({ query, partitions: params?.partitions }))
      .filter(
        ({ query }) => /^(\/\*.*?\*\/ )?DELETE FROM/.test(query) && !/_org_copy_/.test(query),
      );
  };
  const fullCopies = () => harness.said.filter((line) => line.startsWith("Full copy ended"));

  beforeEach(async () => {
    harness = await MoveHarness.open({ tables: A_TABLE_OF_EACH_KIND });
    const { shared: into } = harness;
    for (const trace of ["t1", "t2", "t3"]) await harness.add({ into, trace });
    await harness.add({ into, trace: "old", hoursAgo: FOUR_WEEKS_AGO });
    await harness.add({ into, trace: "g1", tenant: "project_globex" });
    await harness.add({ into, trace: "g2", tenant: "project_globex", hoursAgo: FOUR_WEEKS_AGO });
    await (await harness.driver({ direction: "out" })).run();
  }, 180_000);

  afterEach(() => harness.close(), 60_000);

  /** @scenario "A move back copies only what changed since the switch" */
  it("brings back what was added, changed and deleted, and leaves the old rows in place", async () => {
    const { shared, own } = harness;
    await harness.add({ into: own, trace: "t4", hoursAgo: 0 });
    await own.command({
      query: `INSERT INTO trace_summaries (TenantId, TraceId, OccurredAt, CreatedAt, UpdatedAt, SpanCount)
        SELECT TenantId, TraceId, OccurredAt, CreatedAt, now64(3), 7 FROM trace_summaries WHERE TraceId = 't2'`,
    });
    await harness.remove({ from: own, trace: "t1" });
    await moveBack();

    const query =
      "SELECT TraceId AS trace, toUInt32(ifNull(SpanCount, 0)) AS spans FROM trace_summaries FINAL ORDER BY trace";
    expect(await rowsOf({ client: shared, query, params: {} })).toEqual([
      { trace: "g1", spans: 0 },
      { trace: "g2", spans: 0 },
      { trace: "old", spans: 0 },
      { trace: "t2", spans: 7 },
      { trace: "t3", spans: 0 },
      { trace: "t4", spans: 0 },
    ]);
    expect(fullCopies()).toHaveLength(1);
    expect(deletes).toEqual([]);
  }, 180_000);

  /** @scenario "A move back copies again the partitions whose old rows are gone" */
  it("copies the week that is gone again, and only that week", async () => {
    const { shared } = harness;
    await shared.command({
      query: "ALTER TABLE trace_summaries DELETE WHERE TraceId = 'old'",
      clickhouse_settings: { mutations_sync: "2" },
    });
    const [week] = await rowsOf<{ id: string }>({
      client: shared,
      query: "SELECT DISTINCT _partition_id AS id FROM trace_summaries WHERE TraceId = 'g2'",
      params: {},
    });
    await moveBack();

    expect(await harness.tracesOn(shared)).toEqual(["g1", "g2", "old", "t1", "t2", "t3"]);
    expect(fullCopies()).toHaveLength(1);
    expect(deletes).toEqual([
      { query: expect.stringContaining("trace_summaries"), partitions: [week?.id] },
    ]);
  }, 180_000);

  /** @scenario "A sum is right after a move back that starts from the old rows" */
  it("counts what each server's rollup counted once", async () => {
    const count = (into: typeof harness.own, spans: number) =>
      into.command({
        query: `INSERT INTO trace_analytics_rollup (TenantId, BucketStart, Model, SpanType, SpanCount) SELECT 'project_a', toStartOfHour(now64(3)), 'gpt', 'llm', ${spans}`,
      });
    await moveBack();
    await count(harness.shared, 3);
    await (await harness.driver({ direction: "out" })).run();
    await count(harness.own, 4);
    await moveBack();

    const query = "SELECT toUInt32(sum(SpanCount)) AS spans FROM trace_analytics_rollup";
    expect(await rowsOf({ client: harness.shared, query, params: {} })).toEqual([{ spans: 7 }]);
    expect(fullCopies()).toHaveLength(1);
  }, 180_000);

  /** @scenario "A move back that stopped goes on from the old rows" */
  it("goes on from the old rows after a driver that died", async () => {
    await harness.add({ into: harness.own, trace: "t4", hoursAgo: 0 });
    await harness.dieAfter({ direction: "back", step: "prepared" });
    await moveBack();

    expect(await harness.tracesOn(harness.shared)).toEqual([
      "g1",
      "g2",
      "old",
      "t1",
      "t2",
      "t3",
      "t4",
    ]);
    expect(fullCopies()).toHaveLength(1);
  }, 180_000);

  /** @scenario "A table with a longer memory of its deletes is not copied in full" */
  it("repeats more deletes than the server's own setting keeps", async () => {
    const { own } = harness;
    await own.command({
      query: "ALTER TABLE trace_summaries MODIFY SETTING finished_mutations_to_keep = 1000",
    });
    for (let index = 0; index < 101; index += 1) {
      await own.command({
        query: `ALTER TABLE trace_summaries DELETE WHERE TenantId = 'project_a' AND TraceId = 'none ${index}'`,
      });
    }
    await harness.remove({ from: own, trace: "t1" });
    await moveBack();

    expect(harness.said).toContain("Repeated 102 deletes and updates on the target");
    expect(await harness.tracesOn(harness.shared)).toEqual(["g1", "g2", "old", "t2", "t3"]);
    expect(deletes).toEqual([]);
  }, 180_000);
});
