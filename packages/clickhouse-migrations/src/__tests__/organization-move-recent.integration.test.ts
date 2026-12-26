/**
 * A hold that reads what was written since the last comparison, and what is looked up after the
 * switch for that.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 * @vitest-environment node
 */
import { nowInstant } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { rowsOf } from "../organization-copy.replicas.ts";
import type { MoveStep } from "../organization-move.ts";
import { HAS_CLICKHOUSE, MoveHarness } from "./support/organization-move.harness.ts";

const DAY_MS = 24 * 3_600_000;

describe.skipIf(!HAS_CLICKHOUSE)("given an organization with a large week", () => {
  let harness: MoveHarness;
  /** One moment for every event, so that all of them are in one week. */
  const at = nowInstant().epochMilliseconds - DAY_MS;

  beforeEach(async () => {
    harness = await MoveHarness.open();
  }, 180_000);
  afterEach(() => harness.close(), 60_000);

  const addEvents = ({
    from,
    count,
    isRecent,
  }: {
    from: number;
    count: number;
    /** Whether the events say that they were written now. */
    isRecent: boolean;
  }) =>
    harness.shared.command({
      query: `INSERT INTO event_log (TenantId, AggregateType, AggregateId, EventId, EventType, IdempotencyKey, EventPayload, EventOccurredAt, EventTimestamp, CreatedAt)
        SELECT 'project_a', 'trace', id, id, 'made_up', id, '{}', ${at}, 1, ${isRecent ? "now64(3) + INTERVAL 1 HOUR" : "now64(3) - INTERVAL 1 HOUR"}
        FROM (SELECT leftPad(toString(number), 12, '0') AS id FROM numbers({from:UInt32}, {count:UInt32}))`,
      query_params: { from, count },
    });

  const eventsOn = async (which: "shared" | "own"): Promise<number | undefined> => {
    const query = "SELECT toUInt32(count()) AS events FROM event_log FINAL";
    const [row] = await rowsOf<{ events: number }>({ client: harness[which], query, params: {} });
    return row?.events;
  };

  const clock = async (): Promise<string> => {
    const query = "SELECT toString(now64(6)) AS time";
    const [row] = await rowsOf<{ time: string }>({ client: harness.shared, query, params: {} });
    return row?.time ?? "";
  };

  /** The rows of the event log that statements read between two moments, on either server. */
  const rowsRead = async ({ from, to }: { from: string; to: string }): Promise<number> => {
    await harness.shared.command({ query: "SYSTEM FLUSH LOGS" });
    const tables = await Promise.all(
      (["shared", "own"] as const).map(async (which) => {
        const { database } = await harness.server(which);
        return `${database}.event_log`;
      }),
    );
    const [row] = await rowsOf<{ rows: number }>({
      client: harness.shared,
      query: `SELECT toUInt32(sum(read_rows)) AS rows FROM system.query_log
        WHERE event_date >= yesterday() AND type = 'QueryFinish'
          AND event_time_microseconds BETWEEN {from:String} AND {to:String}
          AND hasAny(tables, {tables:Array(String)})`,
      params: { from, to, tables },
    });
    return row?.rows ?? 0;
  };

  /** Moves a week of so many events, to which some are added just before the writes stop. */
  const rowsReadInTheHold = async (events: number) => {
    // Every part from before the hold is an old one to a driver whose clock is an hour ahead.
    harness.ledger.now = async () => nowInstant().add({ hours: 1 });
    await addEvents({ from: 0, count: events, isRecent: false });
    const times = new Map<MoveStep, string>();
    const driver = await harness.driver({
      direction: "out",
      afterStep: async (step) => {
        if (step === "held") await addEvents({ from: events, count: 10, isRecent: true });
        times.set(step, await clock());
      },
    });
    await driver.run();
    const [from = "", to = ""] = [times.get("closed"), times.get("last copy")];
    return rowsRead({ from, to });
  };

  /** @scenario "The hold reads no more of a week that holds more rows" */
  it("reads as many rows in the hold for 200,000 events as for 20,000", async () => {
    const few = await rowsReadInTheHold(20_000);
    expect(await eventsOn("own")).toBe(20_010);
    await harness.close();
    harness = await MoveHarness.open();
    const many = await rowsReadInTheHold(200_000);

    expect(await eventsOn("own")).toBe(200_010);
    expect(few).toBeGreaterThan(0);
    expect(few).toBeLessThan(20_000);
    expect(many).toBeLessThanOrEqual(few);
  }, 180_000);

  /** @scenario "The last copy and its comparison are done once while writes run" */
  it("copies a row before the hold, and one that arrives after that in the hold", async () => {
    await addEvents({ from: 0, count: 100, isRecent: false });
    const { ledger, own } = harness;
    const { recordCopied } = ledger;
    let copies = 0;
    // The record of the delta is written after it copied and before the servers are compared.
    ledger.recordCopied = async (input) => {
      await recordCopied(input);
      copies += 1;
      if (copies === 2) await addEvents({ from: 100, count: 5, isRecent: true });
    };
    let onOwn: number | undefined;
    const driver = await harness.driver({
      direction: "out",
      afterStep: async (step) => {
        if (step !== "held") return;
        onOwn = await eventsOn("own");
        await addEvents({ from: 105, count: 5, isRecent: true });
      },
    });
    await driver.run();

    expect(onOwn).toBe(105);
    expect(await eventsOn("own")).toBe(110);
    expect(harness.said).toContainEqual(
      expect.stringMatching(
        /^Writes are expected.*copying 1 tables.*in 1 partitions by their latest rows and 0 in full/,
      ),
    );
    expect(
      await rowsOf({ client: own, query: "SHOW TABLES LIKE '_org_copy%'", params: {} }),
    ).toEqual([]);
  }, 180_000);

  /** @scenario "A row the hold could not tell from older ones is brought over after the switch" */
  it("finds a row with an old time that was merged into the older ones", async () => {
    await addEvents({ from: 0, count: 100, isRecent: false });
    const driver = await harness.driver({
      direction: "out",
      afterStep: async (step) => {
        if (step !== "held") return;
        await addEvents({ from: 100, count: 1, isRecent: false });
        await harness.shared.command({ query: "OPTIMIZE TABLE event_log FINAL" });
      },
    });
    const { late, unchecked } = await driver.run();

    expect(harness.said).toContainEqual(
      expect.stringMatching(/^Every row is looked up again in event_log \d+$/),
    );
    expect(harness.said).toContain("Late rows brought over: event_log 1");
    expect({ late, unchecked }).toEqual({ late: [], unchecked: [] });
    expect(await eventsOn("own")).toBe(101);
  }, 180_000);

  /** @scenario "Late rows of a large week are looked up by their keys" */
  it("adds 5,000 late rows in one pass, and no deleted one", async () => {
    const week = 400_000;
    await addEvents({ from: 0, count: week, isRecent: false });
    const { shared, own } = harness;
    const { database } = await harness.server("own");
    let switchedAt = "";
    const driver = await harness.driver({
      direction: "out",
      afterStep: async (step) => {
        if (step !== "switched") return;
        await own.command({
          query: `ALTER TABLE event_log DELETE WHERE TenantId = 'project_a' AND IdempotencyKey IN ('000000000007', '000000400007')`,
          clickhouse_settings: { mutations_sync: "2" },
        });
        await addEvents({ from: week, count: 5_000, isRecent: true });
        switchedAt = await clock();
      },
    });
    const { late } = await driver.run();
    await shared.command({ query: "SYSTEM FLUSH LOGS" });
    const inserts = await rowsOf<{ rows: number }>({
      client: shared,
      query: `SELECT toUInt32(read_rows) AS rows FROM system.query_log
        WHERE event_date >= yesterday() AND type = 'QueryFinish' AND query_kind = 'Insert'
          AND event_time_microseconds > {from:String} AND has(tables, {table:String})`,
      params: { from: switchedAt, table: `${database}.event_log` },
    });

    expect(late).toEqual([]);
    expect(harness.said).toContain("Late rows brought over: event_log 4999");
    // The deleted row of the week stays away, and so does the deleted one that came late.
    expect(await eventsOn("own")).toBe(week - 1 + 4_999);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]?.rows).toBeLessThan(week / 4);
  }, 180_000);

  /** @scenario "A delete that would make the hold too long is caught up with first" */
  it("compares again before the hold where a delete makes the comparison long", async () => {
    await addEvents({ from: 0, count: 100, isRecent: false });
    const { ledger, shared } = harness;
    const { recordCopied } = ledger;
    let copies = 0;
    ledger.recordCopied = async (input) => {
      await recordCopied(input);
      copies += 1;
      if (copies !== 2) return;
      await shared.command({
        query:
          "ALTER TABLE event_log DELETE WHERE TenantId = 'project_a' AND EventId = '000000000007'",
        clickhouse_settings: { mutations_sync: "2" },
      });
    };
    const driver = await harness.driver({
      direction: "out",
      onContents: (contents) => {
        const read = contents.differences.bind(contents);
        contents.differences = async (input) => {
          // A whole partition of the event log that takes long to read.
          if (input.partitions?.has("event_log") === true) {
            await new Promise((resolve) => setTimeout(resolve, 9_000));
          }
          return read(input);
        };
      },
    });
    await driver.run();

    expect(harness.said).toContainEqual(
      expect.stringMatching(/after a delete: both servers are compared again$/),
    );
    expect(harness.said.filter((line) => line.startsWith("Writes run again"))).toEqual([]);
    expect(await eventsOn("own")).toBe(99);
  }, 180_000);

  /** @scenario "The time to close the old server is measured there" */
  it("closes a second way first, counts that time and leaves nothing of it", async () => {
    await addEvents({ from: 0, count: 1, isRecent: false });
    const ways: string[][] = [];
    const driver = await harness.driver({
      direction: "out",
      afterStep: async (step) => {
        if (step === "prepared") ways.push(await harness.moveDatabases());
      },
    });
    await driver.run();

    expect(harness.said).toContainEqual(
      expect.stringMatching(/^Closing the old server took [\d.]+ s in a trial$/),
    );
    // Half as long again as the trial, and the two seconds an insert may take.
    expect(harness.said).toContainEqual(
      expect.stringMatching(/^Writes are expected.*closing the old server 2\.\d s/),
    );
    expect(ways).toEqual([[expect.stringMatching(/_[1-9]\d*$/)]]);
    expect(await harness.moveDatabases()).toEqual([]);
  }, 180_000);
});
