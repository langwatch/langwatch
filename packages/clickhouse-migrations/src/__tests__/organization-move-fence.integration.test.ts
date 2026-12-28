/** @vitest-environment node */

/**
 * The database of aliases that closes the shared server for one organization.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { isMoveFenceRefusal } from "@langwatch/clickhouse-client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AliasFence } from "../organization-move.fence.ts";
import { HAS_CLICKHOUSE, MoveHarness } from "./support/organization-move.harness.ts";

/** Fewer than a server's own limit of statements at a time, which a waiting insert counts in. */
const MOST_WAITING = 40;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until all of them ended, and only then fails with the first that failed. */
const endAll = async (running: readonly Promise<unknown>[]) => {
  await Promise.allSettled(running);
  await Promise.all(running);
};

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

  /** An insert that waits in the server's buffer; the answer comes once it is stored or refused. */
  const buffered = ({ trace }: { trace: string }) =>
    harness.shared.insert({
      table: `${way.writeDatabase}.trace_summaries`,
      values: [{ TenantId: "project_a", TraceId: trace, OccurredAt: 1_700_000_000_000 }],
      format: "JSONEachRow",
      query_id: `${way.writeDatabase}_${trace}`,
      clickhouse_settings: {
        async_insert: 1,
        wait_for_async_insert: 1,
        async_insert_use_adaptive_busy_timeout: 0,
        async_insert_busy_timeout_max_ms: 20_000,
        async_insert_busy_timeout_ms: "20000",
      },
    });

  /** Stores the buffer of the whole server, as every move on it does. */
  const flush = () => harness.shared.command({ query: "SYSTEM FLUSH ASYNC INSERT QUEUE" });

  /** The inserts that waited in the buffer and were refused there, by the server's own record. */
  const refusedInTheBuffer = async () => {
    await harness.shared.command({ query: "SYSTEM FLUSH LOGS asynchronous_insert_log" });
    const found = await harness.shared.query({
      query: `SELECT DISTINCT query_id AS id FROM system.asynchronous_insert_log
        WHERE event_date >= yesterday() AND status = 'FlushError'
          AND startsWith(query_id, {way:String}) ORDER BY id`,
      query_params: { way: `${way.writeDatabase}_` },
      format: "JSONEachRow",
    });
    const rows = await found.json<{ id: string }>();
    return rows.map(({ id }) => id.slice(`${way.writeDatabase}_`.length));
  };

  /**
   * Sends buffered inserts until the server is closed, and tells what became of each. They come so
   * close to each other that some wait in the buffer at the close, whoever else empties it.
   */
  const closeUnderInserts = async ({ close }: { close: number }) => {
    let closing = true;
    const inserts: { trace: string; refused: Promise<boolean> }[] = [];
    let waiting = 0;
    const send = async () => {
      while (closing) {
        await pause(2);
        if (waiting >= MOST_WAITING) continue;
        waiting += 1;
        const trace = `buffered_${close}_${String(inserts.length).padStart(5, "0")}`;
        const refused = isRefused(buffered({ trace })).finally(() => (waiting -= 1));
        inserts.push({ trace, refused });
      }
    };
    const sending = Promise.all([send(), send(), send(), send()]);
    await pause(200);
    try {
      await fence.close({ way, timeoutMs: 10_000 });
    } finally {
      closing = false;
      await Promise.allSettled([sending]);
      await endAll([sending, flush(), ...inserts.map((insert) => insert.refused)]);
    }
    const refused = await Promise.all(inserts.map((insert) => insert.refused));
    const tracesWhere = (wanted: boolean) =>
      inserts.filter((_, index) => refused[index] === wanted).map(({ trace }) => trace);
    const inBuffer = await refusedInTheBuffer();
    return { accepted: tracesWhere(false), refused: tracesWhere(true), inBuffer };
  };

  /** @scenario "The fence closes the server for one organization" */
  it("refuses a buffered insert, a new one and a delete, and no other organization", async () => {
    const closes = [await closeUnderInserts({ close: 1 })];
    // Another suite's move can empty the buffer in the very moment of the close: close again then.
    for (let close = 2; close <= 5 && closes.at(-1)?.inBuffer.length === 0; close++) {
      way = await fence.open({ number: close, timeoutMs: 30_000 });
      closes.push(await closeUnderInserts({ close }));
    }
    const { refused: refusedLast = [], inBuffer = [] } = closes.at(-1) ?? {};
    const remove = `ALTER TABLE ${way.writeDatabase}.trace_summaries DELETE WHERE TenantId = 'project_a'`;
    const refused = [
      await isRefused(harness.shared.command({ query: insertOf({ rows: 1 }) })),
      await isRefused(harness.shared.command({ query: remove })),
    ];
    await harness.add({ into: harness.shared, trace: "g1", tenant: "project_globex" });

    const accepted = closes.flatMap((close) => close.accepted);
    expect(inBuffer.length).toBeGreaterThan(0);
    expect(refusedLast).toEqual(expect.arrayContaining(inBuffer));
    expect(refused).toEqual([true, true]);
    expect(await harness.tracesOn(harness.shared)).toEqual([...accepted, "g1"]);
  }, 120_000);

  /** @scenario "Every insert that was not refused is stored once the server is closed" */
  it("has stored every insert it accepted when it says closed, while its buffer is emptied", async () => {
    let closing = true;
    const writes: { trace: string; accepted: Promise<boolean> }[] = [];
    const write = async () => {
      for (let number = 0; closing; number++) {
        const trace = `w${String(number).padStart(4, "0")}`;
        const accepted = buffered({ trace }).then(
          () => true,
          () => false,
        );
        writes.push({ trace, accepted });
        await pause(20);
      }
    };
    const empty = async () => {
      while (closing) {
        await flush();
        await pause(30);
      }
    };
    const loops = [write(), empty()];
    const looped = Promise.allSettled(loops);
    await pause(1_000);
    let storedAtClose: string[] = [];
    try {
      await fence.close({ way, timeoutMs: 20_000 });
      storedAtClose = await harness.tracesOn(harness.shared);
    } finally {
      closing = false;
      await looped;
      await endAll([...loops, flush(), ...writes.map(({ accepted }) => accepted)]);
    }
    const answers = await Promise.all(writes.map(({ accepted }) => accepted));
    const accepted = writes.filter((_, index) => answers[index]).map(({ trace }) => trace);

    expect(accepted.length).toBeGreaterThan(0);
    expect(accepted.length).toBeLessThan(writes.length);
    expect(storedAtClose).toEqual(accepted);
    expect(await harness.tracesOn(harness.shared)).toEqual(accepted);
  }, 120_000);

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
