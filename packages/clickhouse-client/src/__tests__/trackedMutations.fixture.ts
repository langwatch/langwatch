/**
 * Tables on a real ClickHouse, a worker's client that gives up on a request after a second, and
 * merges held still so a delete outlasts it.
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, beforeEach } from "vitest";

import { startTestClickHouseEndpoints } from "../clickhouse-test-endpoints.ts";
import { ClickHouseQueryClient } from "../client.ts";
import type { TrackedMutation } from "../mutationStatement.ts";
import type { QueryDriver } from "../query.ts";
import { TenantGuard } from "../tenantGuard.ts";
import { ClickHouseMutationRunningError } from "../trackedMutations.ts";

const RUN = nanoid(8).replaceAll(/[^a-z0-9]/gi, "x");
const TABLES = [`tracked_mutation_${RUN}_a`, `tracked_mutation_${RUN}_b`] as const;
export const [TABLE, OTHER_TABLE] = TABLES;
export const REQUEST_TIMEOUT_MS = 1_000;
export const BY_TRACE = "TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}";

let url: string;
let probe: ClickHouseClient;
let tenantId: string;
const open: ClickHouseClient[] = [];

/** A worker's client: its request gives up after a second, and it remembers nothing. */
export function newWorker({ waitMs = 200 }: { waitMs?: number } = {}): ClickHouseQueryClient {
  const client = createClient({
    url,
    request_timeout: REQUEST_TIMEOUT_MS,
    clickhouse_settings: { allow_nondeterministic_mutations: 1 },
  });
  open.push(client);
  const driver: QueryDriver = {
    execute: async <Row>({ sql, params, settings }: Parameters<QueryDriver["execute"]>[0]) => {
      const result = await client.query({
        query: sql,
        query_params: params,
        clickhouse_settings: settings,
        format: "JSONEachRow",
      });
      return { rows: await result.json<Row>() };
    },
    insert: async ({ table, rows }) => {
      await client.insert({ table, values: rows, format: "JSONEachRow" });
    },
    command: async ({ sql, params, settings }) => {
      await client.command({ query: sql, query_params: params, clickhouse_settings: settings });
    },
  };
  return new ClickHouseQueryClient({
    tenantGuard: new TenantGuard(),
    driver,
    mutationWaitMs: waitMs,
  });
}

/** The delete an owner sends for these traces of the test's tenant. */
export const deleteOf = (traceIds: string[], table: string = TABLE): TrackedMutation => ({
  tenantId,
  table,
  change: "DELETE",
  where: BY_TRACE,
  params: { tenantId, traceIds },
});

/** Stores one row per trace for the test's tenant. */
export async function store(traceIds: readonly string[], table: string = TABLE): Promise<void> {
  await probe.insert({
    table,
    values: traceIds.map((traceId) => ({ TenantId: tenantId, TraceId: traceId })),
    format: "JSONEachRow",
  });
}

/** The traces the test's tenant still has rows of, in order. */
export async function storedTraces(table: string = TABLE): Promise<string[]> {
  const result = await probe.query({
    query: `SELECT TraceId FROM ${table} WHERE TenantId = {tenantId:String} ORDER BY TraceId`,
    query_params: { tenantId },
    format: "JSONEachRow",
  });
  return (await result.json<{ TraceId: string }>()).map((row) => row.TraceId);
}

/** How many deletes of the test's tenant the server lists, over both tables. */
export async function sentDeletes(): Promise<number> {
  const result = await probe.query({
    query:
      "SELECT toUInt32(count()) AS sent FROM system.mutations WHERE database = currentDatabase() " +
      "AND table IN {tables:Array(String)} AND position(command, {tenantId:String}) > 0",
    query_params: { tables: [...TABLES], tenantId },
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ sent: number }>();
  return row?.sent ?? 0;
}

/** Holds the table's deletes: the server lists them and applies none. */
export const hold = (table: string = TABLE) =>
  probe.command({ query: `SYSTEM STOP MERGES ${table}` });
/** Lets the table's held deletes run. */
export const release = (table: string = TABLE) =>
  probe.command({ query: `SYSTEM START MERGES ${table}` });

/** Ends a delete the server cannot apply, which would otherwise be tried for ever. */
export async function killDeletes(): Promise<void> {
  await probe.command({
    query: "KILL MUTATION WHERE database = currentDatabase() AND table = {table:String} SYNC",
    query_params: { table: TABLE },
  });
}

/** Asks until the answer is not "still running", as the queue does, and counts the asks. */
export async function askUntilDone(mutation: TrackedMutation): Promise<number> {
  for (let asks = 1; asks <= 60; asks += 1) {
    try {
      await newWorker().mutate({ mutations: [mutation] });
      return asks;
    } catch (error) {
      if (!(error instanceof ClickHouseMutationRunningError)) throw error;
    }
  }
  throw new Error("The delete never finished");
}

/** Two tables of a tenant of its own per test, dropped with their clients at the end. */
export function useTrackedTables(): void {
  beforeAll(async () => {
    const [endpoint] = await startTestClickHouseEndpoints({
      suite: "tracked-mutations",
      names: ["shared"],
      environment: process.env,
    });
    if (endpoint === undefined) throw new Error("No ClickHouse endpoint was provisioned");
    url = endpoint.url;
    probe = createClient({ url });
    for (const table of TABLES) {
      await probe.command({
        query: `CREATE TABLE ${table} (TenantId String, TraceId String)
          ENGINE = MergeTree ORDER BY (TenantId, TraceId)`,
      });
    }
  }, 120_000);

  beforeEach(() => {
    tenantId = `tenant-${nanoid()}`;
  });

  afterAll(async () => {
    for (const table of TABLES)
      await probe?.command({ query: `DROP TABLE IF EXISTS ${table} SYNC` });
    await Promise.all([probe, ...open].map((client) => client?.close()));
  });
}
