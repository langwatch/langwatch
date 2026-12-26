/** @vitest-environment node */

/**
 * Deletes on a real ClickHouse that outlast the client's request timeout: each is sent once and
 * found again by its mark, across retries and clients that share nothing.
 * Spec: packages/clickhouse-client/specs/tracked-mutations.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { startTestClickHouseEndpoints } from "../clickhouse-test-endpoints.ts";
import { ClickHouseQueryClient } from "../client.ts";
import type { TrackedMutation } from "../mutationStatement.ts";
import type { QueryDriver } from "../query.ts";
import { TenantGuard } from "../tenantGuard.ts";
import {
  ClickHouseMutationFailedError,
  ClickHouseMutationRunningError,
} from "../trackedMutations.ts";

const RUN = nanoid(8).replaceAll(/[^a-z0-9]/gi, "x");
const TABLES = [`tracked_mutation_${RUN}_a`, `tracked_mutation_${RUN}_b`] as const;
const [TABLE, OTHER_TABLE] = TABLES;
const REQUEST_TIMEOUT_MS = 1_000;
const BY_TRACE = "TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}";

let url: string;
let probe: ClickHouseClient;
let tenantId: string;
const open: ClickHouseClient[] = [];

/** A worker's client: its request gives up after a second, and it remembers nothing. */
function newWorker({ waitMs = 200 }: { waitMs?: number } = {}): ClickHouseQueryClient {
  const client = createClient({
    url,
    request_timeout: REQUEST_TIMEOUT_MS,
    clickhouse_settings: { allow_nondeterministic_mutations: "1" },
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

const deleteOf = (traceIds: string[], table: string = TABLE): TrackedMutation => ({
  tenantId,
  table,
  change: "DELETE",
  where: BY_TRACE,
  params: { tenantId, traceIds },
});

async function store(traceIds: readonly string[], table: string = TABLE): Promise<void> {
  await probe.insert({
    table,
    values: traceIds.map((traceId) => ({ TenantId: tenantId, TraceId: traceId })),
    format: "JSONEachRow",
  });
}

async function storedTraces(table: string = TABLE): Promise<string[]> {
  const result = await probe.query({
    query: `SELECT TraceId FROM ${table} WHERE TenantId = {tenantId:String} ORDER BY TraceId`,
    query_params: { tenantId },
    format: "JSONEachRow",
  });
  return (await result.json<{ TraceId: string }>()).map((row) => row.TraceId);
}

async function sentDeletes(): Promise<number> {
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

const hold = (table: string = TABLE) => probe.command({ query: `SYSTEM STOP MERGES ${table}` });
const release = (table: string = TABLE) => probe.command({ query: `SYSTEM START MERGES ${table}` });

/** Asks until the answer is not "still running", as the queue does, and counts the asks. */
async function askUntilDone(mutation: TrackedMutation): Promise<number> {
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
  for (const table of TABLES) await probe?.command({ query: `DROP TABLE IF EXISTS ${table} SYNC` });
  await Promise.all([probe, ...open].map((client) => client?.close()));
});

describe("ClickHouseQueryClient.mutate", () => {
  describe("given a delete slower than the client's request timeout", () => {
    /** @scenario A delete slower than the client waits for finishes */
    it("ends done, with the rows gone and one delete sent", async () => {
      await store(["slow-1", "slow-2", "kept"]);
      const slow: TrackedMutation = {
        ...deleteOf(["slow-1", "slow-2"]),
        // Each row of the part takes a second, so the delete runs for about three.
        where: `${BY_TRACE} AND sleepEachRow(1) = 0`,
      };
      const startedAt = performance.now();

      const asks = await askUntilDone(slow);

      expect(performance.now() - startedAt).toBeGreaterThan(REQUEST_TIMEOUT_MS);
      expect(asks).toBeGreaterThan(1);
      expect(await storedTraces()).toEqual(["kept"]);
      expect(await sentDeletes()).toBe(1);
    });
  });

  describe("given a delete another worker sent that still runs", () => {
    /** @scenario A delete still running is not sent again by another worker */
    it("says when to ask again and sends nothing", async () => {
      await store(["held"]);
      await hold();
      try {
        const asked = () => newWorker().mutate({ mutations: [deleteOf(["held"])] });
        await expect(asked()).rejects.toBeInstanceOf(ClickHouseMutationRunningError);

        const error = await asked().catch((caught: unknown) => caught);

        expect(error).toMatchObject({ waiting: true, retryAfterMs: expect.any(Number) });
        expect(await sentDeletes()).toBe(1);
      } finally {
        await release();
      }
      await askUntilDone(deleteOf(["held"]));
      expect(await storedTraces()).toEqual([]);
      expect(await sentDeletes()).toBe(1);
    });

    /** @scenario A delete of fewer rows waits for the one that covers them */
    it("waits for it when a retry names fewer of its rows, whatever characters they hold", async () => {
      const [quoted, broken] = ["it's \\ one", "line\nbreak\ttab"];
      await store([quoted, broken, "uncovered"]);
      await hold();
      try {
        await expect(
          newWorker().mutate({ mutations: [deleteOf([quoted, broken])] }),
        ).rejects.toBeInstanceOf(ClickHouseMutationRunningError);
        for (const fewer of [[quoted], [broken]]) {
          await expect(newWorker().mutate({ mutations: [deleteOf(fewer)] })).rejects.toBeInstanceOf(
            ClickHouseMutationRunningError,
          );
        }
        expect(await sentDeletes()).toBe(1);

        await expect(
          newWorker().mutate({ mutations: [deleteOf([quoted, "uncovered"])] }),
        ).rejects.toBeInstanceOf(ClickHouseMutationRunningError);
        expect(await sentDeletes()).toBe(2);
      } finally {
        await release();
      }
    });

    /** @scenario An ID that only occurs inside another ID is not covered */
    it("sends the delete of an ID written inside another one", async () => {
      const [inside, outer] = ["a", "prefix'a"];
      await store([inside, outer]);
      await hold();
      try {
        for (const id of [outer, inside]) {
          await expect(newWorker().mutate({ mutations: [deleteOf([id])] })).rejects.toBeInstanceOf(
            ClickHouseMutationRunningError,
          );
        }
        expect(await sentDeletes()).toBe(2);
      } finally {
        await release();
      }
    });

    /** @scenario An ID that looks like a mark does not hide the delete */
    it("finds the delete of ids written like a mark", async () => {
      const looksLikeMarks = ["langwatch-mutation-0", `langwatch-mutation-${"a".repeat(32)}`];
      await store(looksLikeMarks);
      await hold();
      try {
        for (let ask = 0; ask < 2; ask++) {
          await expect(
            newWorker().mutate({ mutations: [deleteOf(looksLikeMarks)] }),
          ).rejects.toBeInstanceOf(ClickHouseMutationRunningError);
        }
        expect(await sentDeletes()).toBe(1);
      } finally {
        await release();
      }
    });
  });

  /** @scenario A delete of rows stored just now is sent whatever was sent before */
  it("sends a delete of rows stored just now and does not wait for it", async () => {
    await store(["late"]);
    await askUntilDone(deleteOf(["late"]));
    await store(["late"]);
    await hold();
    try {
      await newWorker().sendMutations({ mutations: [deleteOf(["late"])] });
      expect(await sentDeletes()).toBe(2);
    } finally {
      await release();
    }
    await vi.waitFor(async () => expect(await storedTraces()).toEqual([]), { timeout: 20_000 });
  });

  describe("given a delete that finished", () => {
    /** @scenario A finished delete is not sent again while its rows are gone */
    it("sends nothing while its rows are gone", async () => {
      await store(["done"]);
      await askUntilDone(deleteOf(["done"]));

      await newWorker().mutate({ mutations: [deleteOf(["done"])] });

      expect(await sentDeletes()).toBe(1);
    });

    /** @scenario Rows stored after a delete finished are deleted by asking again */
    it("sends it again for a row stored since", async () => {
      await store(["late"]);
      await askUntilDone(deleteOf(["late"]));
      await store(["late"]);

      await askUntilDone(deleteOf(["late"]));

      expect(await storedTraces()).toEqual([]);
      expect(await sentDeletes()).toBe(2);
    });
  });

  /** @scenario "A row stored while another worker's delete runs is deleted too" */
  it("sends one more delete for a row stored while the first one ran", async () => {
    await store(["during"]);
    await hold();
    const asked = () => newWorker().mutate({ mutations: [deleteOf(["during"])] });
    try {
      await expect(asked()).rejects.toBeInstanceOf(ClickHouseMutationRunningError);
      await store(["during"]);
      await expect(asked()).rejects.toBeInstanceOf(ClickHouseMutationRunningError);
      expect(await sentDeletes()).toBe(1);
      const waiting = newWorker({ waitMs: 30_000 }).mutate({ mutations: [deleteOf(["during"])] });
      await release();
      await waiting;
    } finally {
      await release();
    }

    expect(await storedTraces()).toEqual([]);
    expect(await sentDeletes()).toBe(2);
  });

  describe("given a request that deletes a row and stores it again", () => {
    const mutations = () => [{ ...deleteOf(["again"]), requestId: "request-1" }];

    /**
     * @scenario "A row stored again after its request's delete stays"
     * @scenario "A request waits for the deletes it sent"
     */
    it("deletes the old row once, keeps the new one and waits for the delete", async () => {
      await newWorker().settleMutations({ mutations: mutations() });
      expect(await sentDeletes()).toBe(0);
      await store(["again"]);
      await hold();
      try {
        for (const ask of ["mutateOnce", "mutateOnce", "settleMutations"] as const) {
          await expect(newWorker()[ask]({ mutations: mutations() })).rejects.toBeInstanceOf(
            ClickHouseMutationRunningError,
          );
        }
        await store(["again"]);
      } finally {
        await release();
      }

      await newWorker({ waitMs: 30_000 }).settleMutations({ mutations: mutations() });
      await newWorker().mutateOnce({ mutations: mutations() });

      expect(await storedTraces()).toEqual(["again"]);
      expect(await sentDeletes()).toBe(1);
    });
  });

  /** @scenario Several deletes are sent together and all waited for */
  it("ends once the rows of every table asked for are gone", async () => {
    await store(["both"]);
    await store(["both"], OTHER_TABLE);
    await hold();
    const mutations = [deleteOf(["both"]), deleteOf(["both"], OTHER_TABLE)];
    try {
      await expect(newWorker().mutate({ mutations })).rejects.toThrow(TABLE);
      expect(await sentDeletes()).toBe(2);
    } finally {
      await release();
    }

    await newWorker({ waitMs: 30_000 }).mutate({ mutations });

    expect(await storedTraces()).toEqual([]);
    expect(await storedTraces(OTHER_TABLE)).toEqual([]);
    expect(await sentDeletes()).toBe(2);
  });

  /** @scenario A delete the server fails is reported with its reason */
  it("fails with the server's reason when it cannot apply the delete", async () => {
    await store(["broken"]);
    const broken: TrackedMutation = {
      ...deleteOf(["broken"]),
      where: `${BY_TRACE} AND throwIf(TraceId = 'broken', 'cannot read this part') = 0`,
    };
    try {
      const error = await newWorker({ waitMs: 5_000 })
        .mutate({ mutations: [broken] })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ClickHouseMutationFailedError);
      expect(String(error)).toContain("cannot read this part");
    } finally {
      await probe.command({
        query: "KILL MUTATION WHERE database = currentDatabase() AND table = {table:String} SYNC",
        query_params: { table: TABLE },
      });
    }
  });
});
