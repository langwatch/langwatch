/**
 * A server that refuses a debit's insert token still gets the debit, and a debit of several
 * budgets fails only once none of its inserts is under way.
 * Spec: specs/ai-gateway/budgets.feature
 */
import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { GatewayBudgetClickHouseRepository } from "../clickhouse.gateway-budget.repository.ts";
import type {
  GatewayClickHouseClient,
  GatewayClickHouseResolver,
} from "../clickhouse.gateway-session.store.ts";

type Insert = Parameters<GatewayClickHouseClient["insert"]>[0];

function refusalOf(code: string): Error {
  return Object.assign(new Error(`ClickHouse refused the insert with ${code}`), { code });
}

/** An empty ledger that refuses each insert with a token, by this code. */
function serverRefusingTokens({ code }: { code: string }) {
  const tried: (string | undefined)[] = [];
  const stored: Insert[] = [];
  const resolve: GatewayClickHouseResolver = async () => ({
    query: async () => ({ json: async () => [] }),
    insert: async (input: Insert) => {
      const token = input.clickhouse_settings?.insert_deduplication_token;
      tried.push(token === undefined ? undefined : String(token));
      if (token !== undefined) throw refusalOf(code);
      stored.push(input);
    },
  });
  return { resolve, tried, stored };
}

function debitOf({
  gatewayRequestId,
  budgetId = "budget-1",
}: {
  gatewayRequestId: string;
  budgetId?: string;
}) {
  return {
    tenantId: "project-a",
    budgetId,
    scope: "PROJECT" as const,
    scopeId: "project-a",
    window: "MONTH" as const,
    virtualKeyId: "vk-1",
    gatewayRequestId,
    amountNanoUsd: 1_000,
    tokensInput: 1,
    tokensOutput: 1,
    tokensCacheRead: 0,
    tokensCacheWrite: 0,
    model: "gpt-5-mini",
    status: "SUCCESS" as const,
    occurredAt: nowInstant(),
  };
}

describe("given a ClickHouse server that takes no insert token for a view", () => {
  describe("when two requests of a project are debited", () => {
    /** @scenario "A debit is stored on a server that takes no insert token for a view" */
    it("stores both, and tries a token for the first one only", async () => {
      const server = serverRefusingTokens({ code: "344" });
      const budget = GatewayBudgetClickHouseRepository.create(server.resolve);

      await budget.insertDebitsForBudgets([debitOf({ gatewayRequestId: "request-1" })]);
      await budget.insertDebitsForBudgets([debitOf({ gatewayRequestId: "request-2" })]);

      expect(server.tried).toEqual([expect.stringContaining("request-1"), undefined, undefined]);
      expect(server.stored.map(({ values }) => values[0]?.GatewayRequestId)).toEqual([
        "request-1",
        "request-2",
      ]);
    });
  });

  describe("when the insert fails for another reason", () => {
    /** @scenario "A debit is stored on a server that takes no insert token for a view" */
    it("passes the failure on and stores no row", async () => {
      const server = serverRefusingTokens({ code: "252" });
      const budget = GatewayBudgetClickHouseRepository.create(server.resolve);

      await expect(
        budget.insertDebitsForBudgets([debitOf({ gatewayRequestId: "request-1" })]),
      ).rejects.toThrow("ClickHouse refused the insert with 252");
      expect(server.stored).toEqual([]);
    });
  });
});

describe("given a request that charges two budgets", () => {
  /** @scenario "A debit that fails has no insert under way" */
  it("fails with the first failure, and only once the other budget's insert ended", async () => {
    let endSlowInsert = () => {};
    const slowInsert = new Promise<void>((resolve) => (endSlowInsert = resolve));
    const budget = GatewayBudgetClickHouseRepository.create(async () => ({
      query: async () => ({ json: async () => [] }),
      insert: async ({ values }: Insert) => {
        if (values[0]?.BudgetId === "budget-1") throw refusalOf("252");
        await slowInsert;
      },
    }));
    let hasEnded = false;

    const failure = budget
      .insertDebitsForBudgets([
        debitOf({ gatewayRequestId: "request-1" }),
        debitOf({ gatewayRequestId: "request-1", budgetId: "budget-2" }),
      ])
      .catch((error: unknown) => error)
      .finally(() => (hasEnded = true));
    await new Promise((resolve) => setImmediate(resolve));
    const hadEndedBefore = hasEnded;
    endSlowInsert();

    expect(await failure).toEqual(refusalOf("252"));
    expect(hadEndedBefore).toBe(false);
  });
});
