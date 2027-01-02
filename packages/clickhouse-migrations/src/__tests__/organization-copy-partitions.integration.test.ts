/**
 * How a full copy goes partition by partition: what one that fails costs, and what the next keeps.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 * @vitest-environment node
 */
import { type Instant, nowInstant } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { copyQueryPrefix } from "../organization-copy.base.ts";
import { CopyBeginning } from "../organization-copy.began.ts";
import { rowsOf } from "../organization-copy.replicas.ts";
import { endStoppedInserts, killStatement } from "../organization-copy.stop.ts";
import { HAS_CLICKHOUSE, MoveHarness } from "./support/organization-move.harness.ts";

type Client = MoveHarness["own"];

const MEMORY_MIB = 500;
/** One insert of the large payloads takes over 30 seconds where other files share the server. */
const REQUEST_TIMEOUT_MS = 120_000;
/** For the rows the tests make up, which are not what is measured. One large payload a block. */
const UNLIMITED = { max_memory_usage: "0", max_block_size: "1", max_threads: 1 };
const LARGE = { ...UNLIMITED, min_insert_block_size_rows: "1", min_insert_block_size_bytes: "1" };

/**
 * Lets the first insert like this one store its rows and then fail as one that ran out of memory:
 * how much a server needs for the same rows differs with its version.
 */
function runOutOfMemoryOnce({
  client,
  isMeant,
}: {
  client: Client;
  isMeant: (input: { query: string; query_params?: Record<string, unknown> }) => boolean;
}): void {
  const send = client.command.bind(client);
  let isDone = false;
  client.command = async (input) => {
    if (isDone || !input.query.startsWith("INSERT") || !isMeant(input)) return send(input);
    isDone = true;
    await send(input);
    throw Object.assign(new Error("Query memory limit exceeded"), { code: "241" });
  };
}

describe.skipIf(!HAS_CLICKHOUSE)("given a full copy of many weeks", () => {
  let harness: MoveHarness;

  beforeEach(async () => {
    harness = await MoveHarness.open({
      memoryMib: MEMORY_MIB,
      requestTimeoutMs: REQUEST_TIMEOUT_MS,
    });
  }, 180_000);
  afterEach(() => harness.close(), 60_000);

  /** Events of one week, written a day ago, each with a payload of so many MB or a small one. */
  const addEvents = ({
    name,
    count = 1,
    weeksAgo,
    megabytes = "0",
    isLate = false,
    into = harness.shared,
  }: {
    name: string;
    count?: number;
    weeksAgo: number;
    /** An expression over `number`. */
    megabytes?: string;
    /** Written now. */
    isLate?: boolean;
    into?: Client;
  }) =>
    into.command({
      query: `INSERT INTO event_log (TenantId, AggregateType, AggregateId, EventId, EventType,
          IdempotencyKey, CreatedAt, EventPayload, EventOccurredAt, EventTimestamp)
        SELECT 'project_a', 'trace', id, id, 'made_up', id,
          now64(3) - toIntervalDay({daysOld:UInt32}),
          concat('{}', repeat(repeat('x', 1000000), ${megabytes})),
          toUnixTimestamp64Milli(now64(3) - toIntervalWeek({weeksAgo:UInt32})), 1
        FROM (SELECT number, concat({name:String}, toString(number)) AS id
          FROM numbers({count:UInt32}))`,
      query_params: { name, count, weeksAgo, daysOld: isLate ? 0 : 1 },
      clickhouse_settings: LARGE,
    });

  const remove = ({ name, from = harness.shared }: { name: string; from?: Client }) =>
    from.command({
      query: "ALTER TABLE event_log DELETE WHERE startsWith(IdempotencyKey, {name:String})",
      query_params: { name },
      clickhouse_settings: { mutations_sync: "2" },
    });

  const namesOn = async (client: Client) =>
    (
      await rowsOf<{ name: string }>({
        client,
        query: "SELECT IdempotencyKey AS name FROM event_log FINAL ORDER BY name",
        params: {},
      })
    ).map(({ name }) => name);

  /** The aggregates the view named, which reads find a week by. */
  const indexedOn = async (client: Client) =>
    (
      await rowsOf<{ name: string }>({
        client,
        query: `SELECT AggregateId AS name FROM event_log_id_index
          GROUP BY name ORDER BY name`,
        params: {},
      })
    ).map(({ name }) => name);

  /** Lets the first copy of the partition that holds this event run out of memory. */
  const runOutOfMemoryAt = async ({ event }: { event: string }) => {
    const [week] = await rowsOf<{ id: string }>({
      client: harness.shared,
      query: "SELECT _partition_id AS id FROM event_log WHERE IdempotencyKey = {event:String}",
      params: { event },
    });
    runOutOfMemoryOnce({
      client: harness.shared,
      isMeant: ({ query, query_params: params }) =>
        query.includes("'event_log'") && params?.partition === week?.id,
    });
  };

  /** The inserts of the target's parts, by which a week that was copied again is told. */
  const partsOf = async ({ weeksAgo }: { weeksAgo: number }) =>
    rowsOf<{ part: string }>({
      client: harness.own,
      query: `SELECT DISTINCT splitByChar('_', _part)[2] AS part FROM event_log
        WHERE toStartOfWeek(fromUnixTimestamp64Milli(EventOccurredAt))
          = toStartOfWeek(now64(3) - toIntervalWeek({weeksAgo:UInt32}))`,
      params: { weeksAgo },
    });

  /** Runs a move up to the end of its first copy. */
  const copyFirst = async ({ copyBeganAt }: { copyBeganAt?: Instant } = {}) => {
    const driver = await harness.driver({
      direction: "out",
      push: true,
      ...(copyBeganAt === undefined ? {} : { copyBeganAt }),
      afterStep: async (step) => {
        if (step === "copied") throw new Error("stopped after the first copy");
      },
    });
    return driver.run().then(
      () => "ended",
      (error: Error) => error.message,
    );
  };

  /** A row that no statement of these tests can take: the copy stops at its week. */
  const addTooLarge = (weeksAgo: number) =>
    addEvents({ name: "too-large-", weeksAgo, megabytes: "400" });

  const began = async () =>
    new CopyBeginning({
      client: harness.own,
      database: (await harness.server("own")).database,
      organizationId: harness.tenants[0] ?? "",
    }).read();

  /** @scenario "A week with many large payloads is copied row by row" */
  it("copies payloads of 10 to 60 MB beside each other, each row once", async () => {
    await addEvents({ name: "early-", count: 300, weeksAgo: 4 });
    // Stored by the first try before it comes to the ones that are too much.
    const blocks = "if(number % 120 = 0, 40, 0)";
    await addEvents({ name: "in-blocks-", count: 360, weeksAgo: 3, megabytes: blocks });
    await addEvents({
      name: "large-",
      count: 24,
      weeksAgo: 3,
      megabytes: "10 + 10 * (number % 6)",
    });
    await addEvents({ name: "small-", count: 300, weeksAgo: 3 });
    await addEvents({ name: "late-", count: 300, weeksAgo: 2 });
    // One part a week, as merges leave them: the payloads stand beside each other.
    await harness.shared.command({ query: "OPTIMIZE TABLE event_log FINAL" });
    await runOutOfMemoryAt({ event: "large-0" });

    expect(await copyFirst()).toBe("stopped after the first copy");
    const again = harness.said.filter((line) => line.includes("one row at a time"));
    expect(again).toEqual([expect.stringMatching(/^Copying event_log, partition \d+ again/)]);
    const names = await namesOn(harness.shared);
    expect(names).toHaveLength(1_284);
    expect(await namesOn(harness.own)).toEqual(names);
    const query = "SELECT toUInt32(count()) AS stored FROM event_log";
    expect(await rowsOf({ client: harness.own, query, params: {} })).toEqual([{ stored: 1_284 }]);
    expect(await indexedOn(harness.own)).toEqual(names);
  }, 240_000);

  /** @scenario "A full copy that failed goes on where it stopped" */
  it("keeps the weeks that are there, and brings what changed between the two runs", async () => {
    await addEvents({ name: "a-", count: 20, weeksAgo: 9 });
    await addEvents({ name: "b-", count: 20, weeksAgo: 7 });
    await addTooLarge(5);
    await addEvents({ name: "c-", count: 20, weeksAgo: 3 });
    const failed = await copyFirst();
    expect(failed).toMatch(/Copying event_log, partition \d+ failed: .*memory limit/i);
    const first = await began();
    const kept = await partsOf({ weeksAgo: 9 });

    await remove({ name: "too-large-" });
    await remove({ name: "b-1" });
    await addEvents({ name: "between-", count: 2, weeksAgo: 7 });
    await addEvents({ name: "new-week-", weeksAgo: 1 });
    // Rows the stopped insert left without their view's, as an insert that fails may.
    await harness.own.command({ query: "TRUNCATE TABLE event_log_id_index" });

    expect(await copyFirst()).toBe("stopped after the first copy");
    const names = await namesOn(harness.shared);
    expect(await namesOn(harness.own)).toEqual(names);
    expect(await indexedOn(harness.own)).toEqual(names);
    expect(await partsOf({ weeksAgo: 9 })).toEqual(kept);
    expect(harness.said).toContain("Copied event_log: 3 partitions, 1 were there already");
    expect((await harness.ledger.read()).copiedSince).toEqual(first);
    expect(await began()).toBeUndefined();
  }, 240_000);

  /** @scenario "A row written or deleted late in a week that stays reaches the new server" */
  it("brings over and deletes in a week that differs only in late rows", async () => {
    await addEvents({ name: "a-", count: 20, weeksAgo: 9 });
    await addEvents({ name: "copied-", count: 20, weeksAgo: 9, isLate: true });
    await addTooLarge(5);
    expect(await copyFirst()).toMatch(/memory limit/i);
    await remove({ name: "too-large-" });
    await addEvents({ name: "late-", count: 2, weeksAgo: 9, isLate: true });
    await remove({ name: "copied-1" });
    expect(await copyFirst()).toBe("stopped after the first copy");
    expect(harness.said).toContain("Copied event_log: 0 partitions, 1 were there already");

    const driver = await harness.driver({ direction: "out", push: true });
    await driver.run();
    expect(await namesOn(harness.own)).toEqual(await namesOn(harness.shared));
  }, 240_000);

  /** @scenario "The start of a copy that failed can be told, and never moves forward" */
  it("takes the time told for a copy that kept none, and the earlier of two", async () => {
    await addEvents({ name: "a-", count: 20, weeksAgo: 3 });
    const hourAgo = nowInstant().subtract({ hours: 1 });
    const later = nowInstant().add({ hours: 1 });
    expect(await copyFirst({ copyBeganAt: later })).toMatch(/cannot have begun at/);
    expect(await namesOn(harness.own)).toEqual([]);

    await addTooLarge(2);
    expect(await copyFirst({ copyBeganAt: hourAgo })).toMatch(/memory limit/i);
    expect(await began()).toEqual(hourAgo);
    await copyFirst({ copyBeganAt: nowInstant() });
    expect(await began()).toEqual(hourAgo);
    await remove({ name: "too-large-" });
    await copyFirst();
    expect((await harness.ledger.read()).copiedSince).toEqual(hourAgo);
  }, 240_000);

  const debits = "gateway_budget_ledger_events";

  /** Debits of 1 USD of one month. */
  const addDebits = ({
    into = harness.shared,
    name,
    count = 1,
    month = 12,
  }: {
    into?: Client;
    name: string;
    count?: number;
    month?: number;
  }) =>
    into.command({
      query: `INSERT INTO ${debits} (TenantId, BudgetId, Scope, ScopeId, Window, VirtualKeyId,
          GatewayRequestId, AmountUSD, Model, ProviderSlot, Status, OccurredAt, EventTimestamp)
        SELECT 'project_a', 'b1', 'project', 'project_a', 'DAY', 'vk',
          concat({name:String}, toString(number)), 1,
          'm', 'p', 'success',
          toDateTime64('2026-${month}-01 10:00:00', 3), 1
        FROM numbers({count:UInt32})`,
      query_params: { name, count },
      clickhouse_settings: LARGE,
    });

  /** The debits stored and the sum that the view kept of them. */
  const debitsOn = async (client: Client) => ({
    stored: await rowsOf({
      client,
      query: `SELECT GatewayRequestId AS name FROM ${debits} ORDER BY name`,
      params: {},
    }),
    spent: await rowsOf({
      client,
      query: `SELECT BudgetId, toString(sumMerge(SpendUSD)) AS spent
        FROM gateway_budget_scope_totals GROUP BY BudgetId`,
      params: {},
    }),
  });

  const saidByRow = () => harness.said.filter((line) => line.includes("one row at a time"));

  /** @scenario "A table whose view keeps a sum starts again as a whole" */
  it("counts each debit of a budget once after a copy that stopped", async () => {
    await addDebits({ name: "r", count: 2 });
    // What the stopped copy left: one of the two rows, which the view added to its sum.
    await addDebits({ into: harness.own, name: "r" });

    await copyFirst({ copyBeganAt: nowInstant().subtract({ minutes: 5 }) });
    const { stored, spent } = await debitsOn(harness.own);
    expect(stored).toHaveLength(2);
    expect(spent).toEqual([{ BudgetId: "b1", spent: "2" }]);
  }, 240_000);

  /** @scenario "A sum is right after a copy that took too much memory" */
  it("counts each debit once where the second month takes too much memory", async () => {
    await addDebits({ name: "early-", count: 20, month: 11 });
    await addDebits({ name: "late-", count: 24 });
    runOutOfMemoryOnce({
      client: harness.shared,
      isMeant: ({ query, query_params: params }) =>
        query.includes(`'${debits}'`) && params?.partition === "202612",
    });

    expect(await copyFirst()).toBe("stopped after the first copy");
    expect(saidByRow()).toEqual([
      expect.stringMatching(/^Copying gateway_budget_ledger_events, partition \d+ again/),
    ]);
    const copied = await debitsOn(harness.own);
    expect(copied).toEqual(await debitsOn(harness.shared));
    expect(copied.stored).toHaveLength(44);
    expect(copied.spent).toEqual([{ BudgetId: "b1", spent: "44" }]);
  }, 240_000);

  /** @scenario "A delta that copies a whole table goes on after it took too much memory" */
  it("copies a whole table again in a delta, one month or one row at a time", async () => {
    await addEvents({ name: "early-", count: 20, weeksAgo: 4 });
    await addEvents({ name: "late-", count: 24, weeksAgo: 3 });
    await addDebits({ name: "r", count: 24 });
    // Rows that the old server deleted, and forgot that it did.
    await addEvents({ name: "gone-", weeksAgo: 4, into: harness.own });
    await addDebits({ name: "gone-", into: harness.own });

    await runOutOfMemoryAt({ event: "late-0" });
    runOutOfMemoryOnce({
      client: harness.own,
      isMeant: ({ query }) => query.includes(debits) && /FROM \S*_org_copy_base_/.test(query),
    });
    const copy = await harness.copyOut({
      push: true,
      request: {
        kind: "delta",
        window: { since: nowInstant().subtract({ minutes: 1 }).toString(), until: undefined },
        only: ["event_log", debits],
        replaced: new Map([["event_log", "whole"]]),
      },
    });
    await copy.copy();

    expect(saidByRow().toSorted()).toEqual([
      expect.stringMatching(/^Copying event_log, partition \d+ again/),
      expect.stringMatching(/^Copying gateway_budget_ledger_events again/),
    ]);
    const names = await namesOn(harness.shared);
    expect(names).toHaveLength(44);
    expect(await namesOn(harness.own)).toEqual(names);
    expect(await indexedOn(harness.own)).toEqual(names);
    expect(await debitsOn(harness.own)).toEqual(await debitsOn(harness.shared));
  }, 240_000);

  /**
   * Begins an insert that adds a debit a second, as a driver that died leaves one. It still runs
   * when this returns; `ended` tells how it ended.
   */
  const leaveInsert = async ({ id, seconds }: { id: string; seconds: number }) => {
    const { database } = await harness.server("own");
    const left = harness.shared
      .command({
        query: `INSERT INTO ${database}.${debits} (TenantId, BudgetId, Scope, ScopeId, Window,
            VirtualKeyId, GatewayRequestId, AmountUSD, Model, ProviderSlot, Status, OccurredAt,
            EventTimestamp)
          SELECT 'project_a', 'b1', 'project', 'project_a', 'DAY', 'vk',
            concat('stray-', toString(number), substring(toString(sleepEachRow(1)), 2)), 1, 'm',
            'p', 'success', toDateTime64('2026-12-01 10:00:00', 3), 1
          FROM numbers({seconds:UInt32})`,
        query_id: id,
        query_params: { seconds },
        clickhouse_settings: { ...LARGE, function_sleep_max_microseconds_per_block: "0" },
      })
      .then(
        () => "ended by itself",
        () => "ended by the copy",
      );
    await expect
      .poll(async () => (await debitsOn(harness.own)).stored.length, { timeout: 20_000 })
      .toBeGreaterThan(0);
    return { ended: left };
  };

  /** @scenario "An insert of a stopped copy ends before the next one begins" */
  it.each([
    { what: "of this organization", prefix: () => copyQueryPrefix(ofAcme()) },
    { what: "that names no organization", prefix: () => "langwatch-copy-" },
  ])(
    "ends an insert $what that a dead driver left on the old server",
    async ({ prefix }) => {
      await addDebits({ name: "r", count: 2 });
      const { ended } = await leaveInsert({
        id: `${prefix()}${crypto.randomUUID()}`,
        seconds: 120,
      });

      expect(await copyFirst()).toBe("stopped after the first copy");
      expect(await ended).toBe("ended by the copy");
      expect(await debitsOn(harness.own)).toEqual(await debitsOn(harness.shared));
    },
    240_000,
  );

  const ofAcme = () => ({ organizationId: harness.tenants[0] ?? "" });

  /** @scenario "An insert of a stopped delta ends before the next delta begins" */
  it("ends an insert that a dead driver left after the first copy was recorded", async () => {
    await addDebits({ name: "r", count: 2 });
    expect(await copyFirst()).toBe("stopped after the first copy");
    const id = `${copyQueryPrefix(ofAcme())}${crypto.randomUUID()}`;
    const { ended } = await leaveInsert({ id, seconds: 120 });

    await (await harness.driver({ direction: "out", push: true })).run();
    expect(await ended).toBe("ended by the copy");
    expect(await debitsOn(harness.own)).toEqual(await debitsOn(harness.shared));
  }, 240_000);

  /** @scenario "A move ends no insert of another organization's copy" */
  it("lets the insert of another organization's copy run on", async () => {
    const id = `${copyQueryPrefix({ organizationId: "org_globex" })}${crypto.randomUUID()}`;
    const { ended } = await leaveInsert({ id, seconds: 120 });
    const [source, target] = [await harness.server("shared"), await harness.server("own")];
    const debitsStored = async () => (await debitsOn(harness.own)).stored.length;

    const { database } = target;
    await endStoppedInserts({ source, target, database, ...ofAcme() });
    const stored = await debitsStored();
    await expect.poll(debitsStored, { timeout: 20_000 }).toBeGreaterThan(stored);

    await killStatement({ client: source.client, cluster: source.cluster, queryId: id });
    await ended;
  }, 120_000);
});
