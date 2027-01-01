/**
 * What a statement of a copy or a move needs of memory, however much an organization holds.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 * @vitest-environment node
 */
import { nowInstant } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { stagedBaseOf } from "../organization-copy.base.ts";
import { rowsOf } from "../organization-copy.replicas.ts";
import { chooseRows } from "../organization-move.choice.ts";
import { OrganizationMoveContents } from "../organization-move.contents.ts";
import { partsSeenBy } from "../organization-move.touched.ts";
import { HAS_CLICKHOUSE, MoveHarness } from "./support/organization-move.harness.ts";

type Client = MoveHarness["own"];

const MEMORY_MIB = 48;
const WEEKS = 40;
const WHOLE = { since: undefined, until: undefined };
/** For the rows the tests make up: not measured, but small, as other suites share the server. */
const UNLIMITED = {
  max_memory_usage: "0",
  max_partitions_per_insert_block: "0",
  max_threads: 1,
  min_insert_block_size_rows: "50000",
};
const EVENT_COLUMNS =
  "TenantId, AggregateType, AggregateId, EventId, EventType, IdempotencyKey, EventPayload, EventOccurredAt, EventTimestamp";

describe.skipIf(!HAS_CLICKHOUSE)("given statements that may take little memory", () => {
  let harness: MoveHarness;

  beforeEach(async () => {
    harness = await MoveHarness.open({ memoryMib: MEMORY_MIB });
    // The parts stay as they were written, and no merge takes memory beside what is measured.
    for (const client of [harness.shared, harness.own]) {
      await client.command({ query: "SYSTEM STOP MERGES event_log" });
    }
  }, 180_000);
  afterEach(() => harness.close(), 60_000);

  const addEvents = ({
    into,
    ids,
    weeks,
  }: {
    into: Client;
    ids: { from: number; count: number };
    weeks: number;
  }) =>
    into.command({
      query: `INSERT INTO event_log (${EVENT_COLUMNS})
        SELECT 'project_a', 'trace', id, id, 'made_up', id, '{}', at, 1
        FROM (SELECT hex(MD5(toString(number))) AS id,
          toUnixTimestamp64Milli(now64(3) - toIntervalWeek(number % {weeks:UInt32} + 1)) AS at
          FROM numbers({from:UInt32}, {count:UInt32}))`,
      query_params: { weeks, ...ids },
      clickhouse_settings: UNLIMITED,
    });

  /** A million events of 40 weeks, in several parts for each week. */
  const addManyWeeks = async () => {
    for (let from = 0; from < 1_000_000; from += 200_000) {
      await addEvents({ into: harness.shared, ids: { from, count: 200_000 }, weeks: WEEKS });
    }
  };

  /** What a copy does without a limit: the rows shared holds, in a table of the other server. */
  const takeOver = async ({ table, into = table }: { table: string; into?: string }) => {
    const { database } = await harness.server("shared");
    await harness.own.command({
      query: `INSERT INTO ${into} SELECT * FROM ${database}.${table}`,
      clickhouse_settings: UNLIMITED,
    });
  };

  const rowsIn = async ({ client, table }: { client: Client; table: string }) => {
    const [row] = await rowsOf<{ rows: number; keys: number }>({
      client,
      query: `SELECT toUInt32(count()) AS rows, toUInt32(uniqExact(key)) AS keys
        FROM (SELECT ${table === "event_log" ? "IdempotencyKey" : "GatewayRequestId"} AS key FROM ${table})`,
      params: {},
      settings: UNLIMITED,
    });
    return row;
  };

  const countOfEvents = async () => {
    const copy = await harness.copyOut({ request: { kind: "full", window: WHOLE } });
    const { tables } = await copy.plan();
    return tables.find(({ plan }) => plan.table === "event_log")?.sourceRows;
  };

  /** @scenario "Counting many weeks takes the memory of one" */
  it("counts 40 weeks, which one statement cannot", async () => {
    await addManyWeeks();
    const query = "SELECT count() FROM event_log FINAL WHERE TenantId = 'project_a'";

    await expect(rowsOf({ client: harness.shared, query, params: {} })).rejects.toThrow(
      /memory limit exceeded/i,
    );
    expect(await countOfEvents()).toBe(1_000_000);
  }, 120_000);

  /** @scenario "A row that is in two weeks counts the same on both servers" */
  it("counts an event of two weeks twice on each server, and calls them a match", async () => {
    await addEvents({ into: harness.shared, ids: { from: 0, count: 3 }, weeks: 1 });
    await addEvents({ into: harness.shared, ids: { from: 2, count: 1 }, weeks: 2 });
    await harness.shared.command({
      query: `INSERT INTO event_log (${EVENT_COLUMNS})
        SELECT * REPLACE(EventOccurredAt - 5 * 7 * 86400000 AS EventOccurredAt)
        FROM (SELECT ${EVENT_COLUMNS} FROM event_log LIMIT 1 BY IdempotencyKey)`,
    });
    const copy = await harness.copyOut({ request: { kind: "full", window: WHOLE } });
    const { tables } = await copy.copy();

    expect(tables.find(({ plan }) => plan.table === "event_log")).toMatchObject({
      verdict: "match",
      sourceRows: 6,
      targetRowsAfter: 6,
    });
  }, 120_000);

  /** @scenario "Comparing many weeks takes the memory of one" */
  it("compares 40 weeks, and names the one that lost a row", async () => {
    await addManyWeeks();
    await takeOver({ table: "event_log" });
    const contents = await OrganizationMoveContents.open({
      source: await harness.server("shared"),
      target: await harness.server("own"),
      settings: {},
      tablesAtOnce: 8,
    });
    const compare = async () =>
      (await contents.differences({ tenantIds: harness.tenants, withLimits: true })).differences;

    expect(await compare()).toEqual([]);

    // A server that merges nothing runs no delete either.
    await harness.own.command({ query: "SYSTEM START MERGES event_log" });
    await harness.own.command({
      query: `DELETE FROM event_log WHERE IdempotencyKey = (
        SELECT argMin(IdempotencyKey, EventOccurredAt) FROM event_log)`,
      clickhouse_settings: UNLIMITED,
    });
    expect(await compare()).toEqual([
      expect.objectContaining({ table: "event_log", sourceRows: 25_000, targetRows: 24_999 }),
    ]);
  }, 120_000);

  /** @scenario "Finding what changed takes little memory for any number of rows" */
  it("finds the 40 weeks that were written after the comparison", async () => {
    const server = await harness.server("shared");
    const target = await harness.server("own");
    const seen = {
      source: await partsSeenBy({ server }),
      target: await partsSeenBy({ server: target }),
    };
    const since = nowInstant().subtract({ minutes: 10 }).toString();
    await addEvents({ into: harness.shared, ids: { from: 0, count: WEEKS }, weeks: WEEKS });
    await addEvents({ into: harness.shared, ids: { from: WEEKS, count: 600_000 }, weeks: 1 });
    const { tables } = await OrganizationMoveContents.open({
      source: server,
      target,
      settings: {},
      tablesAtOnce: 8,
    });
    const { tenants: tenantIds } = harness;
    const none = new Map();
    const { recent } = await chooseRows({
      source: server,
      target,
      tables,
      changed: none,
      compared: { seen, older: seen, since, tenantIds, differing: none, onlyLately: none },
      tenantIds,
    });

    expect(recent.get("event_log")).toHaveLength(WEEKS);
  }, 120_000);

  /** @scenario "Bringing late rows over takes the same memory for a week of any size" */
  it("adds the late rows of a week whose keys do not fit in one statement", async () => {
    const many = 600_000;
    await addEvents({ into: harness.shared, ids: { from: 0, count: many }, weeks: 1 });
    await takeOver({ table: "event_log" });
    await addEvents({ into: harness.shared, ids: { from: many, count: 7 }, weeks: 1 });
    const partitions = await rowsOf<{ id: string }>({
      client: harness.shared,
      query: "SELECT DISTINCT _partition_id AS id FROM event_log",
      params: {},
    });
    const wanted = [
      {
        table: "event_log",
        partitions: partitions.map(({ id }) => id),
        key: ["TenantId", "AggregateType", "AggregateId", "IdempotencyKey"],
        version: "EventTimestamp",
        deleted: [],
        expiresAt: null,
        among: null,
      },
    ];
    const request = { kind: "late", window: WHOLE, only: ["event_log"] } as const;
    const atOnce = await harness.copyOut({ request, keysAtOnce: many * 2 });
    const inParts = await harness.copyOut({ request, keysAtOnce: 50_000 });

    await expect(atOnce.addLacking({ wanted })).rejects.toThrow(/memory limit exceeded/i);
    expect(await inParts.addLacking({ wanted })).toEqual([
      { table: "event_log", added: 7, left: 0 },
    ]);
    expect(await rowsIn({ client: harness.own, table: "event_log" })).toEqual({
      rows: many + 7,
      keys: many + 7,
    });
  }, 120_000);

  /** @scenario "Adding what a table gained takes the same memory for a table of any size" */
  it("adds the debits of a budget made since its base, each once", async () => {
    const table = "gateway_budget_ledger_events";
    const many = 1_200_000;
    const addDebits = ({ from, count }: { from: number; count: number }) =>
      harness.shared.command({
        query: `INSERT INTO ${table} (TenantId, BudgetId, Scope, ScopeId, Window, VirtualKeyId, GatewayRequestId, AmountUSD, Model, ProviderSlot, Status, OccurredAt, EventTimestamp)
          SELECT 'project_a', 'b1', 'project', 'project_a', 'DAY', 'vk', hex(MD5(toString(number))), 1, 'm', 'p', 'success', now64(3), 1
          FROM numbers({from:UInt32}, {count:UInt32})`,
        query_params: { from, count },
        clickhouse_settings: UNLIMITED,
      });
    const window = { since: nowInstant().toString(), until: undefined };
    const only = [table];
    // The delta makes the base, which is empty: the rows then go into both tables unmeasured.
    await (await harness.copyOut({ request: { kind: "delta", window, only } })).copy();
    await addDebits({ from: 0, count: many });
    const [organizationId = ""] = harness.tenants;
    for (const into of [table, stagedBaseOf({ table, organizationId })]) {
      await takeOver({ table, into });
    }
    await addDebits({ from: many, count: 7 });
    const request = { kind: "last", window, only } as const;
    const atOnce = await harness.copyOut({ request, keysAtOnce: many * 2 });
    const inParts = await harness.copyOut({ request, keysAtOnce: 200_000 });

    await expect(atOnce.copy()).rejects.toThrow(/memory limit exceeded/i);
    await inParts.copy();
    expect(await rowsIn({ client: harness.own, table })).toEqual({
      rows: many + 7,
      keys: many + 7,
    });
  }, 120_000);
});
