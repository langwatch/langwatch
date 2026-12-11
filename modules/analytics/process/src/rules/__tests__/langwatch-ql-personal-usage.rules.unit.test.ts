/**
 * The filters keeping each gateway spend dataset to the keys and budgets its reader may see, and
 * the rewrite applying them to every reference, alone or beside a member window.
 * @see specs/lwql/gateway-personal-usage.feature
 */
import {
  LangWatchQLShadowedViewError,
  LangWatchQLTableModifierError,
} from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import {
  personalUsageRowFilters,
  readsPersonalUsage,
} from "../langwatch-ql-personal-usage.rules.ts";
import { scopeLangWatchQL } from "../langwatch-ql-query-scope.rules.ts";
import { LWQL_VIEW_CATALOG } from "../lwql-view-catalog.rules.ts";

const DATABASE = "analytics";
const HIDDEN = { virtualKeyIds: ["vk-ben", "vk-o'neil"], budgetIds: ["bdg-ben"] };
const KEYS_OUT = "VirtualKeyId NOT IN ('vk-ben', 'vk-o\\'neil')";
const BUDGETS_OUT = "BudgetId NOT IN ('bdg-ben')";

const DATASETS = ["gateway_request_spend", "gateway_budget_ledger", "gateway_budget_totals"];

/** Project A read for its whole history, beside project B, which no window names. */
const ONLY_A = {
  memberWindows: [{ projectId: "project_a", from: 0 }],
  projectIds: ["project_a", "project_b"],
};

const filters = personalUsageRowFilters({ database: DATABASE, hidden: HIDDEN });

/** `sql` kept to {@link HIDDEN}'s filters and, when `windowed`, to {@link ONLY_A}. */
function scoped({ sql, windowed = false }: { sql: string; windowed?: boolean }): string {
  return scopeLangWatchQL({
    sql,
    database: DATABASE,
    views: LWQL_VIEW_CATALOG,
    rowFilters: filters,
    ...(windowed ? ONLY_A : {}),
  });
}

describe("personalUsageRowFilters", () => {
  /** @scenario "Each gateway spend dataset leaves out the hidden keys or budgets it names" */
  it("leaves hidden keys out of the request spend, both out of the ledger, budgets out of totals", () => {
    expect(Object.fromEntries(filters)).toEqual({
      "analytics.gateway_request_spend": KEYS_OUT,
      "analytics.gateway_budget_ledger": `${KEYS_OUT} AND ${BUDGETS_OUT}`,
      "analytics.gateway_budget_totals": BUDGETS_OUT,
    });
  });

  /** @scenario "Each gateway spend dataset leaves out the hidden keys or budgets it names" */
  it("filters nothing when nothing is hidden", () => {
    const none = personalUsageRowFilters({
      database: DATABASE,
      hidden: { virtualKeyIds: [], budgetIds: [] },
    });

    expect(none.size).toBe(0);
  });

  /** @scenario "Each gateway spend dataset leaves out the hidden keys or budgets it names" */
  it("filters only the ledger and totals when only budgets are hidden", () => {
    const budgetsOnly = personalUsageRowFilters({
      database: DATABASE,
      hidden: { virtualKeyIds: [], budgetIds: ["bdg-ben"] },
    });

    expect([...budgetsOnly.keys()]).toEqual([
      "analytics.gateway_budget_ledger",
      "analytics.gateway_budget_totals",
    ]);
  });
});

describe("readsPersonalUsage", () => {
  /** @scenario "A run reading no gateway spend dataset asks nothing" */
  it("names each gateway spend dataset and no other view", () => {
    for (const view of DATASETS) {
      expect(readsPersonalUsage({ database: DATABASE, tables: [`analytics.${view}`] })).toBe(true);
    }
    expect(readsPersonalUsage({ database: DATABASE, tables: ["analytics.traces"] })).toBe(false);
  });
});

describe("scopeLangWatchQL with gateway spend filters", () => {
  /** @scenario "Each gateway spend dataset leaves out the hidden keys or budgets it names" */
  it("reads each dataset through its filter", () => {
    expect(scoped({ sql: "SELECT count() FROM gateway_request_spend" })).toBe(
      `SELECT count() FROM (SELECT * FROM gateway_request_spend WHERE ${KEYS_OUT}) ` +
        "AS gateway_request_spend",
    );
    expect(scoped({ sql: "SELECT count() FROM gateway_budget_totals AS t" })).toBe(
      `SELECT count() FROM (SELECT * FROM gateway_budget_totals WHERE ${BUDGETS_OUT}) AS t`,
    );
  });

  /** @scenario "Each gateway spend dataset leaves out the hidden keys or budgets it names" */
  it("filters both sides of a join and leaves other views as written", () => {
    const sql =
      "SELECT count() FROM gateway_budget_ledger AS l " +
      "JOIN traces AS t ON l.GatewayRequestId = t.TraceId";

    expect(scoped({ sql })).toBe(
      "SELECT count() FROM " +
        `(SELECT * FROM gateway_budget_ledger WHERE ${KEYS_OUT} AND ${BUDGETS_OUT}) AS l ` +
        "JOIN traces AS t ON l.GatewayRequestId = t.TraceId",
    );
  });

  /** @scenario "Each gateway spend dataset leaves out the hidden keys or budgets it names" */
  it("holds a member window and the filter together", () => {
    const sql = "SELECT count() FROM gateway_request_spend";

    expect(scoped({ sql, windowed: true })).toBe(
      "SELECT count() FROM (SELECT * FROM gateway_request_spend " +
        `WHERE ((TenantId IN ('project_a'))) AND (${KEYS_OUT})) AS gateway_request_spend`,
    );
  });

  /** @scenario "Each gateway spend dataset leaves out the hidden keys or budgets it names" */
  it("refuses a WITH named like a filtered dataset", () => {
    const sql =
      "SELECT count() FROM gateway_request_spend WHERE 1 IN " +
      "(WITH gateway_request_spend AS (SELECT 1 AS n) SELECT n FROM gateway_request_spend)";

    expect(() => scoped({ sql })).toThrow(LangWatchQLShadowedViewError);
  });

  /** @scenario "Each gateway spend dataset leaves out the hidden keys or budgets it names" */
  it("refuses FINAL on a filtered dataset", () => {
    const sql = "SELECT count() FROM gateway_request_spend FINAL";

    expect(() => scoped({ sql })).toThrow(LangWatchQLTableModifierError);
  });
});
