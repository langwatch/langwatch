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
  checkCallerHiddenUsageParameter,
  personalUsageScope,
  readsPersonalUsage,
} from "../langwatch-ql-personal-usage.rules.ts";
import { scopeLangWatchQL } from "../langwatch-ql-query-scope.rules.ts";
import { LWQL_VIEW_CATALOG } from "../lwql-view-catalog.rules.ts";

const DATABASE = "analytics";
const HIDDEN = {
  virtualKeyIds: ["vk-ben", "vk-o'neil"],
  budgetIds: ["bdg-ben"],
  principalUserIds: ["usr-ben"],
};
const NOTHING_HIDDEN = { virtualKeyIds: [], budgetIds: [], principalUserIds: [] };
const KEYS_OUT = "NOT has({lwql_hidden_keys:Array(String)}, VirtualKeyId)";
const BUDGETS_OUT = "NOT has({lwql_hidden_budgets:Array(String)}, BudgetId)";
const MEMBERS_OUT =
  "NOT (Scope = 'GROUP' AND has({lwql_hidden_principals:Array(String)}, " +
  "splitByChar(':', splitByChar('|', ScopeId)[1])[2]))";

const DATASETS = ["gateway_request_spend", "gateway_budget_ledger", "gateway_budget_totals"];

/** Project A read for its whole history, beside project B, which no window names. */
const ONLY_A = {
  memberWindows: [{ projectId: "project_a", from: 0 }],
  projectIds: ["project_a", "project_b"],
};

const { rowFilters: filters, parameters } = personalUsageScope({
  database: DATABASE,
  hidden: HIDDEN,
});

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

describe("personalUsageScope", () => {
  /** @scenario "Each gateway spend dataset leaves out the hidden keys or budgets it names" */
  it("leaves hidden keys out of the request spend, both out of the ledger, budgets out of totals", () => {
    expect(Object.fromEntries(filters)).toEqual({
      "analytics.gateway_request_spend": KEYS_OUT,
      "analytics.gateway_budget_ledger": `${KEYS_OUT} AND ${BUDGETS_OUT} AND ${MEMBERS_OUT}`,
      "analytics.gateway_budget_totals": `${BUDGETS_OUT} AND ${MEMBERS_OUT}`,
    });
  });

  /** @scenario "The hidden lists are bound as parameters the caller cannot claim" */
  it("binds each hidden list as a parameter and writes no hidden id into a filter", () => {
    expect(parameters).toEqual({
      lwql_hidden_keys: ["vk-ben", "vk-o'neil"],
      lwql_hidden_budgets: ["bdg-ben"],
      lwql_hidden_principals: ["usr-ben"],
    });
    const ids = Object.values(HIDDEN).flat();
    for (const filter of filters.values()) {
      for (const id of ids) expect(filter).not.toContain(id);
    }
  });

  /** @scenario "The hidden lists are bound as parameters the caller cannot claim" */
  it("keeps the statement the same size however many ids are hidden", () => {
    const many = Array.from({ length: 20_000 }, (_, index) => `vk-${index}`);

    const large = personalUsageScope({
      database: DATABASE,
      hidden: { ...NOTHING_HIDDEN, virtualKeyIds: many },
    });

    expect(large.rowFilters.get("analytics.gateway_request_spend")).toBe(KEYS_OUT);
    expect(large.parameters.lwql_hidden_keys).toHaveLength(20_000);
  });

  /** @scenario "A reader who sees every key's spend gets no filter" */
  it("filters nothing and binds nothing when nothing is hidden", () => {
    const none = personalUsageScope({ database: DATABASE, hidden: NOTHING_HIDDEN });

    expect(none.rowFilters.size).toBe(0);
    expect(none.parameters).toEqual({});
  });

  /** @scenario "A reader who sees every key's spend gets no filter" */
  it("leaves the statement as written when nothing is hidden", () => {
    const sql = "SELECT count() FROM gateway_budget_ledger AS l, gateway_request_spend AS r";
    const { rowFilters } = personalUsageScope({ database: DATABASE, hidden: NOTHING_HIDDEN });

    const asRun = scopeLangWatchQL({
      sql,
      database: DATABASE,
      views: LWQL_VIEW_CATALOG,
      rowFilters,
    });

    expect(asRun).toBe(sql);
  });

  /** @scenario "Each gateway spend dataset leaves out the hidden keys or budgets it names" */
  it("filters only the ledger and totals when only budgets are hidden", () => {
    const budgetsOnly = personalUsageScope({
      database: DATABASE,
      hidden: { ...NOTHING_HIDDEN, budgetIds: ["bdg-ben"] },
    });

    expect([...budgetsOnly.rowFilters.keys()]).toEqual([
      "analytics.gateway_budget_ledger",
      "analytics.gateway_budget_totals",
    ]);
    expect(Object.keys(budgetsOnly.parameters)).toEqual(["lwql_hidden_budgets"]);
  });

  /** @scenario "A GROUP budget's per-member rows show only the reader's own" */
  it("filters only the ledger's and totals' GROUP rows when only members are hidden", () => {
    const membersOnly = personalUsageScope({
      database: DATABASE,
      hidden: { ...NOTHING_HIDDEN, principalUserIds: ["usr-ana"] },
    });

    expect(Object.fromEntries(membersOnly.rowFilters)).toEqual({
      "analytics.gateway_budget_ledger": MEMBERS_OUT,
      "analytics.gateway_budget_totals": MEMBERS_OUT,
    });
    expect(membersOnly.parameters).toEqual({ lwql_hidden_principals: ["usr-ana"] });
  });
});

describe("checkCallerHiddenUsageParameter", () => {
  /** @scenario "The hidden lists are bound as parameters the caller cannot claim" */
  it.each([
    ["declares", { declared: [{ name: "lwql_hidden_keys" }] }, "lwql_hidden_keys"],
    ["supplies", { declared: [], supplied: { LWQL_HIDDEN_BUDGETS: [] } }, "lwql_hidden_budgets"],
    ["declares", { declared: [{ name: "lwql_hidden_principals" }] }, "lwql_hidden_principals"],
  ])("names the hidden list a caller %s", (_how, claim, name) => {
    expect(checkCallerHiddenUsageParameter(claim)).toEqual({ kind: "claims", name });
  });

  /** @scenario "The hidden lists are bound as parameters the caller cannot claim" */
  it("names none for a caller's own parameters", () => {
    const check = checkCallerHiddenUsageParameter({
      declared: [{ name: "model" }],
      supplied: { model: "gpt" },
    });

    expect(check).toEqual({ kind: "clean" });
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
      `SELECT count() FROM (SELECT * FROM gateway_budget_totals WHERE ${BUDGETS_OUT} AND ` +
        `${MEMBERS_OUT}) AS t`,
    );
  });

  /** @scenario "Each gateway spend dataset leaves out the hidden keys or budgets it names" */
  it("filters both sides of a join and leaves other views as written", () => {
    const sql =
      "SELECT count() FROM gateway_budget_ledger AS l " +
      "JOIN traces AS t ON l.GatewayRequestId = t.TraceId";

    expect(scoped({ sql })).toBe(
      "SELECT count() FROM " +
        `(SELECT * FROM gateway_budget_ledger WHERE ${KEYS_OUT} AND ${BUDGETS_OUT} AND ` +
        `${MEMBERS_OUT}) AS l ` +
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

  /** @scenario "A WITH expression named like a column a filter reads is refused" */
  it.each(["VirtualKeyId", "budgetid", "Scope", "ScopeId"])(
    "refuses a WITH expression named %s on a filtered read",
    (column) => {
      const sql = `WITH 'vk-shared' AS ${column} SELECT count() FROM gateway_budget_ledger`;

      expect(() => scoped({ sql })).toThrow(LangWatchQLShadowedViewError);
    },
  );

  /** @scenario "A WITH expression named like a column a filter reads is refused" */
  it("keeps a WITH expression with another name, and one on an unfiltered read", () => {
    const named = "WITH 'x' AS label SELECT count() FROM gateway_request_spend";
    const unfiltered = "WITH 'x' AS VirtualKeyId SELECT count() FROM traces";

    expect(scoped({ sql: named })).toContain(KEYS_OUT);
    expect(scoped({ sql: unfiltered })).toBe(unfiltered);
  });
});
