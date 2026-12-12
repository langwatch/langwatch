/**
 * @vitest-environment node
 * Real ClickHouse: a budget's newest ledger rows read without some keys, as the detail reads them
 * again when another member's rows crowd out the shared ones.
 * @see modules/gateway/specs/gateway-budget-service.feature
 */
import { nowInstant, toDate } from "@langwatch/time";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createTestClickHouseClient,
  gatewayClickHouseOver,
  testClickHouseUrl,
} from "../repositories/clickhouse/__tests__/support/clickhouse-endpoint.support.ts";
import { GatewayBudgetClickHouseRepository } from "../repositories/clickhouse/clickhouse.gateway-budget.repository.ts";
import type { BudgetDebitRow } from "../repositories/gateway-budget-spend.repository.ts";

const chUrl = testClickHouseUrl();

const suffix = nanoid(8);
const TENANT_ID = `proj-recent-${suffix}`;
const BUDGET_ID = `bdg-recent-${suffix}`;
const HIDDEN_KEY = `vk-recent-hidden-${suffix}`;
const SHARED_KEY = `vk-recent-shared-${suffix}`;
const READ_LIMIT = 200;
const HIDDEN_ROWS = READ_LIMIT + 1;
const SHARED_ROWS = 3;

let chRepo: GatewayBudgetClickHouseRepository;

/** A debit `secondsAgo` old on the budget, through `virtualKeyId`. */
function debit({
  virtualKeyId,
  index,
  secondsAgo,
}: {
  virtualKeyId: string;
  index: number;
  secondsAgo: number;
}): BudgetDebitRow {
  return {
    tenantId: TENANT_ID,
    budgetId: BUDGET_ID,
    scope: "ORGANIZATION",
    scopeId: `org-recent-${suffix}`,
    window: "MONTH",
    virtualKeyId,
    providerKey: null,
    gatewayRequestId: `req-${virtualKeyId}-${index}`,
    amountNanoUsd: 1_000_000_000,
    tokensInput: 0,
    tokensOutput: 0,
    tokensCacheRead: 0,
    tokensCacheWrite: 0,
    model: "gpt-x",
    durationMs: 10,
    status: "SUCCESS",
    occurredAt: nowInstant().subtract({ seconds: secondsAgo }),
  };
}

/**
 * A debit as the ledger stores it: the columns the recent-events read selects and filters on.
 * Mirrors the repository's `insertRows` mapping: Scope as `scopeToClickHouse` writes
 * ORGANIZATION, and Status lowercased.
 */
function ledgerRecord(row: BudgetDebitRow): Record<string, unknown> {
  return {
    TenantId: row.tenantId,
    BudgetId: row.budgetId,
    Scope: "org",
    ScopeId: row.scopeId,
    Window: "MONTH",
    VirtualKeyId: row.virtualKeyId,
    GatewayRequestId: row.gatewayRequestId,
    AmountNanoUSD: row.amountNanoUsd,
    AmountUSD: (row.amountNanoUsd / 1e9).toFixed(6),
    Model: row.model,
    DurationMS: row.durationMs ?? 0,
    Status: row.status.toLowerCase(),
    OccurredAt: toDate(row.occurredAt),
    EventTimestamp: nowInstant().epochMilliseconds,
  };
}

describe.skipIf(!chUrl)("a budget's recent ledger rows, read without some keys (real CH)", () => {
  beforeAll(async () => {
    chRepo = new GatewayBudgetClickHouseRepository(
      gatewayClickHouseOver(createTestClickHouseClient(chUrl!)),
    );
    // The shared rows are older than every hidden one, so the newest 200 are all hidden. One
    // insert: insertDebit takes one request's rows, and these are 204 requests.
    const shared = Array.from({ length: SHARED_ROWS }, (_, index) =>
      debit({ virtualKeyId: SHARED_KEY, index, secondsAgo: 3_600 + index }),
    );
    const hidden = Array.from({ length: HIDDEN_ROWS }, (_, index) =>
      debit({ virtualKeyId: HIDDEN_KEY, index, secondsAgo: index }),
    );
    const client = createTestClickHouseClient(chUrl!);
    await client.insert({
      table: "gateway_budget_ledger_events",
      values: [...shared, ...hidden].map(ledgerRecord),
      format: "JSONEachRow",
    });
    await client.close();
  }, 300_000);

  afterAll(async () => {
    const client = createTestClickHouseClient(chUrl!);
    for (const table of ["gateway_budget_ledger_events", "gateway_budget_scope_totals"]) {
      await client.command({
        query: `DELETE FROM ${table} WHERE TenantId = {tenantId:String}`,
        query_params: { tenantId: TENANT_ID },
      });
    }
    await client.close();
  }, 120_000);

  describe("when another member's key is left out", () => {
    /** @scenario "Personal-key usage on a budget's detail is visible only to its owner and to those allowed to see other members' personal keys" */
    it("answers exactly the shared rows, past the 201 newer rows of the left-out key", async () => {
      const rows = await chRepo.recentEventsForBudget({
        tenantIds: [TENANT_ID],
        budgetId: BUDGET_ID,
        limit: READ_LIMIT,
        excludingVirtualKeyIds: [HIDDEN_KEY],
      });

      expect(rows).toHaveLength(SHARED_ROWS);
      expect(new Set(rows.map((row) => row.virtualKeyId))).toEqual(new Set([SHARED_KEY]));
    });
  });

  describe("when no key is left out", () => {
    /** @scenario "Personal-key usage on a budget's detail is visible only to its owner and to those allowed to see other members' personal keys" */
    it("answers the newest rows up to the limit", async () => {
      const rows = await chRepo.recentEventsForBudget({
        tenantIds: [TENANT_ID],
        budgetId: BUDGET_ID,
        limit: READ_LIMIT,
        excludingVirtualKeyIds: [],
      });

      expect(rows).toHaveLength(READ_LIMIT);
      expect(new Set(rows.map((row) => row.virtualKeyId))).toEqual(new Set([HIDDEN_KEY]));
    });
  });
});
