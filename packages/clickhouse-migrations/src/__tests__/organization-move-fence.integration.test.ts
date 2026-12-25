/** @vitest-environment node */

/**
 * The database of aliases that closes the shared server for one organization.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { isMoveFenceRefusal } from "@langwatch/clickhouse-client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AliasFence } from "../organization-move.fence.ts";
import { HAS_CLICKHOUSE, MoveHarness } from "./support/organization-move.harness.ts";

describe.skipIf(!HAS_CLICKHOUSE)("given an organization that writes through a move", () => {
  let harness: MoveHarness;
  let fence: AliasFence;
  let way: Awaited<ReturnType<AliasFence["open"]>>;

  beforeEach(async () => {
    harness = await MoveHarness.open();
    fence = harness.fenceOf(await harness.server("shared"));
    way = await fence.open({ number: 1, timeoutMs: 30_000 });
  }, 180_000);

  afterEach(() => harness.close(), 60_000);

  /** An insert of `rows` traces, each stored in its own time. */
  const insertOf = ({ rows, secondsEach = 0 }: { rows: number; secondsEach?: number }) =>
    `INSERT INTO ${way.writeDatabase}.trace_summaries (TenantId, TraceId, OccurredAt)
      SELECT 'project_a', toString(number), now64(3) FROM (SELECT number, sleepEachRow(${secondsEach}) FROM numbers(${rows}))
      SETTINGS max_block_size = 1`;

  /** Whether the server refuses a write because the move's database is gone. */
  const isRefused = (write: Promise<unknown>) =>
    write.then(
      () => false,
      (error: unknown) => isMoveFenceRefusal({ error, name: way.writeDatabase ?? "" }),
    );

  /** @scenario "The fence closes the server for one organization" */
  it("refuses a buffered insert, a new one and a delete, and no other organization", async () => {
    const buffered = isRefused(
      harness.shared.insert({
        table: `${way.writeDatabase}.trace_summaries`,
        values: [{ TenantId: "project_a", TraceId: "buffered", OccurredAt: 1_700_000_000_000 }],
        format: "JSONEachRow",
        clickhouse_settings: {
          async_insert: 1,
          wait_for_async_insert: 1,
          async_insert_use_adaptive_busy_timeout: 0,
          async_insert_busy_timeout_max_ms: "20000",
          async_insert_busy_timeout_ms: "20000",
        },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await fence.close({ way, timeoutMs: 10_000 });
    const remove = `ALTER TABLE ${way.writeDatabase}.trace_summaries DELETE WHERE TenantId = 'project_a'`;
    const refused = [
      await isRefused(harness.shared.command({ query: insertOf({ rows: 1 }) })),
      await isRefused(harness.shared.command({ query: remove })),
      await buffered,
    ];
    await harness.add({ into: harness.shared, trace: "g1", tenant: "project_globex" });

    expect(refused).toEqual([true, true, true]);
    expect(await harness.tracesOn(harness.shared)).toEqual(["g1"]);
  }, 60_000);

  /** @scenario "Two labels that begin alike keep their own ways" */
  it("drops its own databases and not the ones of a longer label", async () => {
    const longer = String(way.writeDatabase).replace(/_1$/, "_eu_1");
    await harness.shared.command({ query: `CREATE DATABASE ${longer}` });

    await fence.dropAll();

    expect(await harness.moveDatabases()).toEqual([longer]);
  }, 60_000);

  /** @scenario "Closing the server waits for an insert that already runs" */
  it("closes only once an insert that already runs has stored all its rows", async () => {
    const ended: string[] = [];
    const insert = harness.shared
      .command({ query: insertOf({ rows: 6, secondsEach: 0.5 }) })
      .then(() => ended.push("insert"));
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await fence.close({ way, timeoutMs: 20_000 });
    ended.push("close");
    await insert;

    expect(ended).toEqual(["insert", "close"]);
    expect(await harness.tracesOn(harness.shared)).toHaveLength(6);
  }, 60_000);

  /** @scenario "A write through the move leaves what a direct write leaves in every table" */
  it("stores the same row and the same view rows both ways, in every column", async () => {
    const tables = await harness.tablesTheAppWrites();
    for (const table of tables) {
      const insertFor = harness.madeUpInsertOf({ table });
      const through = `${way.writeDatabase}.${table.name}`;
      await harness.shared.command(insertFor({ into: table.name, tenant: "project_a" }));
      await harness.shared.command(insertFor({ into: through, tenant: "project_b" }));
    }
    const direct = await harness.everyRowOf({ tenant: "project_a" });
    const throughTheMove = await harness.everyRowOf({ tenant: "project_b" });

    expect(tables.length).toBeGreaterThan(40);
    expect(Object.keys(direct).length).toBeGreaterThan(tables.length);
    expect(throughTheMove).toEqual(direct);
  }, 120_000);
});
