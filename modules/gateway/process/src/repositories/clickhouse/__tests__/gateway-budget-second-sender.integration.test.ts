/**
 * Two senders of one debit on real ClickHouse: both look before either stores, as an outbox job
 * and its repeat can.
 * @vitest-environment node
 * @see specs/ai-gateway/budgets.feature
 */
import { EventEmitter, once } from "node:events";

import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { nowInstant } from "@langwatch/time";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GatewayBudgetClickHouseRepository } from "../clickhouse.gateway-budget.repository.ts";
import type {
  GatewayClickHouseClient,
  GatewayClickHouseResolver,
} from "../clickhouse.gateway-session.store.ts";
import {
  createTestClickHouseClient,
  gatewayClickHouseOver,
  testClickHouseUrl,
} from "./support/clickhouse-endpoint.support.ts";

const LEDGER = "gateway_budget_ledger_events";
const TOTALS = "gateway_budget_scope_totals";
const TOTALS_VIEW = "gateway_budget_scope_totals_mv";
const KEY_BUDGET_ID = "bdg-key";
const PROJECT_BUDGET_ID = "bdg-project";

const chUrl = testClickHouseUrl();
const database = `test_budget_second_sender_${nanoid(8).replaceAll("-", "_").toLowerCase()}`;
let admin: ClickHouseClient;
let sender: ClickHouseClient;
let over: GatewayClickHouseResolver;

type Insert = Parameters<GatewayClickHouseClient["insert"]>[0];

/**
 * The client of `senders` senders: no insert leaves before all of them have looked. With
 * `storedAlone`, the first insert of that request is stored before any other one leaves.
 */
function whereAllLookFirst({
  senders,
  asyncInsert,
  storedAlone,
}: {
  senders: number;
  asyncInsert: 0 | 1;
  storedAlone?: string;
}): GatewayClickHouseResolver {
  const alone = new EventEmitter();
  const aloneStored = storedAlone === undefined ? Promise.resolve() : once(alone, "stored");
  let isAloneSent = storedAlone === undefined;
  const looked = new EventEmitter();
  const allLooked = once(looked, "all");
  let looks = 0;
  return async (tenantId) => {
    const client = await over(tenantId);
    return {
      query: async (input) => {
        const result = await client.query(input);
        looks += 1;
        if (looks === senders) looked.emit("all");
        return result;
      },
      insert: async (input: Insert) => {
        await allLooked;
        const isAlone = !isAloneSent && input.values[0]?.GatewayRequestId === storedAlone;
        if (isAlone) isAloneSent = true;
        else await aloneStored;
        await client.insert({
          ...input,
          clickhouse_settings: {
            ...input.clickhouse_settings,
            async_insert: asyncInsert,
            // Long enough for inserts of the same moment to be stored in one flush.
            async_insert_use_adaptive_busy_timeout: 0,
            async_insert_busy_timeout_ms: 300,
          },
        });
        if (isAlone) alone.emit("stored");
      },
    };
  };
}

function debitOf({
  tenantId,
  budgetId,
  gatewayRequestId = "grq-1",
}: {
  tenantId: string;
  budgetId: string;
  gatewayRequestId?: string;
}) {
  return {
    tenantId,
    budgetId,
    scope: "VIRTUAL_KEY" as const,
    scopeId: "vk-1",
    window: "MONTH" as const,
    virtualKeyId: "vk-1",
    gatewayRequestId,
    amountNanoUsd: 5_000_000,
    tokensInput: 10,
    tokensOutput: 10,
    tokensCacheRead: 0,
    tokensCacheWrite: 0,
    model: "gpt-5-mini",
    status: "SUCCESS" as const,
    occurredAt: nowInstant(),
  };
}

/** What the ledger and the totals hold of a tenant, by budget. */
async function storedOf(tenantId: string) {
  const rowsOf = async (query: string) => {
    const result = await admin.query({ query, query_params: { tenantId }, format: "JSONEachRow" });
    return result.json<{ BudgetId: string; rows: number }>();
  };
  return {
    ledger: await rowsOf(
      `SELECT BudgetId, toUInt32(count()) AS rows FROM ${database}.${LEDGER}
       WHERE TenantId = {tenantId:String} GROUP BY BudgetId ORDER BY BudgetId`,
    ),
    totals: await rowsOf(
      `SELECT BudgetId, toUInt32(countMerge(RequestCount)) AS rows FROM ${database}.${TOTALS}
       WHERE TenantId = {tenantId:String} GROUP BY BudgetId ORDER BY BudgetId`,
    ),
  };
}

/** In how many flushes a tenant's rows were stored, by the first block of each part. */
async function flushesOf(tenantId: string): Promise<number> {
  const result = await admin.query({
    query: `SELECT toUInt32(uniqExact(_block_number)) AS flushes FROM ${database}.${LEDGER}
      WHERE TenantId = {tenantId:String}`,
    query_params: { tenantId },
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ flushes: number }>();
  return row!.flushes;
}

/**
 * The migrated tables and view again in a database of their own. A server of one replica keeps
 * insert tokens only on a table that says how many; replicated tables keep them by themselves.
 */
async function copySchema(source: string): Promise<void> {
  await admin.command({ query: `CREATE DATABASE ${database}` });
  for (const table of [LEDGER, TOTALS]) {
    await admin.command({ query: `CREATE TABLE ${database}.${table} AS ${source}.${table}` });
    await admin.command({
      query: `ALTER TABLE ${database}.${table} MODIFY SETTING non_replicated_deduplication_window = 100`,
    });
    // A part keeps the number of its flush only until it is merged.
    await admin.command({ query: `SYSTEM STOP MERGES ${database}.${table}` });
  }
  const result = await admin.query({
    query: `SELECT as_select FROM system.tables
      WHERE database = {source:String} AND name = {view:String}`,
    query_params: { source, view: TOTALS_VIEW },
    format: "JSONEachRow",
  });
  const [view] = await result.json<{ as_select: string }>();
  const select = view!.as_select.replaceAll(`${source}.`, `${database}.`);
  await admin.command({
    query: `CREATE MATERIALIZED VIEW ${database}.${TOTALS_VIEW} TO ${database}.${TOTALS} AS ${select}`,
  });
}

describe.skipIf(!chUrl)("given a debit that two senders store", () => {
  beforeAll(async () => {
    admin = createTestClickHouseClient(chUrl!);
    await copySchema(chUrl!.pathname.slice(1));
    const own = new URL(chUrl!);
    own.pathname = `/${database}`;
    // The defaults our server image pins: a token alone does not count under them.
    sender = createClient({
      url: own,
      clickhouse_settings: { compatibility: "25.10", date_time_input_format: "best_effort" },
    });
    over = gatewayClickHouseOver(sender);
  }, 60_000);

  afterAll(async () => {
    await admin?.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` });
    await Promise.all([admin?.close(), sender?.close()]);
  });

  describe.each([
    { mode: "waits in the server's buffer", asyncInsert: 1 as const },
    { mode: "is run at once", asyncInsert: 0 as const },
  ])("when both look before either stores and the insert $mode", ({ asyncInsert }) => {
    /** @scenario "Two senders of one debit count its spend once" */
    it("counts the request once in each budget's total", async () => {
      const tenantId = `proj-both-${asyncInsert}`;
      const budget = GatewayBudgetClickHouseRepository.create(
        whereAllLookFirst({ senders: 2, asyncInsert }),
      );
      const rows = [
        debitOf({ tenantId, budgetId: KEY_BUDGET_ID }),
        debitOf({ tenantId, budgetId: PROJECT_BUDGET_ID }),
      ];

      await Promise.all([budget.insertDebitsForBudgets(rows), budget.insertDebitsForBudgets(rows)]);

      const once = [
        { BudgetId: KEY_BUDGET_ID, rows: 1 },
        { BudgetId: PROJECT_BUDGET_ID, rows: 1 },
      ];
      expect(await storedOf(tenantId)).toEqual({ ledger: once, totals: once });
    });

    /** @scenario "A second sender that knows one budget more charges only that one" */
    it("charges the budget only the second sender knows, and the other one once", async () => {
      const tenantId = `proj-more-${asyncInsert}`;
      const budget = GatewayBudgetClickHouseRepository.create(
        whereAllLookFirst({ senders: 2, asyncInsert }),
      );
      const known = debitOf({ tenantId, budgetId: KEY_BUDGET_ID });
      const added = debitOf({ tenantId, budgetId: PROJECT_BUDGET_ID });

      await Promise.all([
        budget.insertDebitsForBudgets([known]),
        budget.insertDebitsForBudgets([known, added]),
      ]);

      const once = [
        { BudgetId: KEY_BUDGET_ID, rows: 1 },
        { BudgetId: PROJECT_BUDGET_ID, rows: 1 },
      ];
      expect(await storedOf(tenantId)).toEqual({ ledger: once, totals: once });
    });
  });

  describe.each([
    { when: "all three are in one flush", storedAlone: undefined, flushes: 1 },
    { when: "the first is stored before", storedAlone: "grq-a", flushes: 2 },
  ])("when another request of the budget is stored beside it and $when", (given) => {
    /** @scenario "A repeated debit in one flush with another request takes nothing from that one" */
    it("counts both requests once", async () => {
      const tenantId = `proj-beside-${given.flushes}`;
      const budget = GatewayBudgetClickHouseRepository.create(
        whereAllLookFirst({ senders: 3, asyncInsert: 1, storedAlone: given.storedAlone }),
      );
      const [repeated, other] = ["grq-a", "grq-b"].map((gatewayRequestId) =>
        debitOf({ tenantId, budgetId: KEY_BUDGET_ID, gatewayRequestId }),
      );

      await Promise.all(
        [repeated!, repeated!, other!].map((debit) => budget.insertDebitsForBudgets([debit])),
      );

      const both = [{ BudgetId: KEY_BUDGET_ID, rows: 2 }];
      expect(await flushesOf(tenantId)).toBe(given.flushes);
      expect(await storedOf(tenantId)).toEqual({ ledger: both, totals: both });
    });
  });
});
