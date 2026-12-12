/**
 * The filters keeping each gateway spend dataset to the keys, budgets and GROUP buckets its reader
 * may see, and the rewrite applying them to every reference, alone or beside a member window.
 * @see specs/lwql/gateway-personal-usage.feature
 */
import {
  LangWatchQLShadowedViewError,
  LangWatchQLTableModifierError,
} from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import { personalUsageScope, readsPersonalUsage } from "../langwatch-ql-personal-usage.rules.ts";
import { scopeLangWatchQL } from "../langwatch-ql-query-scope.rules.ts";
import { LWQL_VIEW_CATALOG } from "../lwql-view-catalog.rules.ts";

const DATABASE = "analytics";
const HIDDEN = {
  virtualKeyIds: ["vk-ben", "vk-o'neil"],
  budgetIds: ["bdg-ben"],
  hidesOtherMembers: true,
  readerUserId: "usr-ana",
};
const NOTHING_HIDDEN = {
  virtualKeyIds: [],
  budgetIds: [],
  hidesOtherMembers: false,
  readerUserId: "usr-ana",
};
const KEYS_OUT = "NOT has({lwql_hidden_keys:Array(String)}, VirtualKeyId)";
const BUDGETS_OUT = "NOT has({lwql_hidden_budgets:Array(String)}, BudgetId)";
/** The ledger writes a GROUP bucket's Scope lowercase, as the gateway's writer maps it. */
const MEMBERS_OUT =
  "NOT (Scope = 'group' AND ({lwql_reader_user:String} = '' OR " +
  "splitByChar(':', splitByChar('|', ScopeId)[1])[2] != {lwql_reader_user:String}))";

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

/** Each view's filter as the SQL it adds. */
const filterSql = (rowFilters: typeof filters) =>
  Object.fromEntries([...rowFilters].map(([view, { sql }]) => [view, sql]));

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
    expect(filterSql(filters)).toEqual({
      "analytics.gateway_request_spend": KEYS_OUT,
      "analytics.gateway_budget_ledger": `${KEYS_OUT} AND ${BUDGETS_OUT} AND ${MEMBERS_OUT}`,
      "analytics.gateway_budget_totals": `${BUDGETS_OUT} AND ${MEMBERS_OUT}`,
    });
  });

  /** @scenario "The hidden lists are bound as parameters the caller cannot claim" */
  it("binds each hidden list and the reader as parameters, and writes no id into a filter", () => {
    expect(parameters).toEqual({
      lwql_hidden_keys: ["vk-ben", "vk-o'neil"],
      lwql_hidden_budgets: ["bdg-ben"],
      lwql_reader_user: "usr-ana",
    });
    const ids = [...HIDDEN.virtualKeyIds, ...HIDDEN.budgetIds, HIDDEN.readerUserId];
    for (const { sql } of filters.values()) {
      for (const id of ids) expect(sql).not.toContain(id);
    }
  });

  /** @scenario "Each gateway spend dataset leaves out the hidden keys or budgets it names" */
  it("names the columns each filter reads, and no other word", () => {
    const columns = Object.fromEntries(
      [...filters].map(([view, { columns: read }]) => [view, read]),
    );

    expect(columns).toEqual({
      "analytics.gateway_request_spend": ["VirtualKeyId"],
      "analytics.gateway_budget_ledger": ["VirtualKeyId", "BudgetId", "Scope", "ScopeId"],
      "analytics.gateway_budget_totals": ["BudgetId", "Scope", "ScopeId"],
    });
  });

  /** @scenario "The hidden lists are bound as parameters the caller cannot claim" */
  it("keeps the statement the same size however many ids are hidden", () => {
    const many = Array.from({ length: 20_000 }, (_, index) => `vk-${index}`);

    const large = personalUsageScope({
      database: DATABASE,
      hidden: { ...NOTHING_HIDDEN, virtualKeyIds: many },
    });

    expect(large.rowFilters.get("analytics.gateway_request_spend")?.sql).toBe(KEYS_OUT);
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
  it("keeps only the reader's GROUP buckets in the ledger and totals, no key hidden", () => {
    const membersOnly = personalUsageScope({
      database: DATABASE,
      hidden: { ...NOTHING_HIDDEN, hidesOtherMembers: true },
    });

    expect(filterSql(membersOnly.rowFilters)).toEqual({
      "analytics.gateway_budget_ledger": MEMBERS_OUT,
      "analytics.gateway_budget_totals": MEMBERS_OUT,
    });
    expect(membersOnly.parameters).toEqual({ lwql_reader_user: "usr-ana" });
  });

  /** @scenario "A run with no person behind it reads only shared-key gateway spend" */
  it("binds an empty reader for a run with no person, so every GROUP bucket is out", () => {
    const noOne = personalUsageScope({
      database: DATABASE,
      hidden: { ...NOTHING_HIDDEN, hidesOtherMembers: true, readerUserId: "" },
    });

    expect(noOne.parameters).toEqual({ lwql_reader_user: "" });
    expect(filterSql(noOne.rowFilters)).toEqual({
      "analytics.gateway_budget_ledger": MEMBERS_OUT,
      "analytics.gateway_budget_totals": MEMBERS_OUT,
    });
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
    "refuses a WITH expression named %s on a filtered read, saying it repeats a column",
    (column) => {
      const sql = `WITH 'vk-shared' AS ${column} SELECT count() FROM gateway_budget_ledger`;

      expect(() => scoped({ sql })).toThrow(LangWatchQLShadowedViewError);
      expect(() => scoped({ sql })).toThrow(/column this read's row filter checks/);
    },
  );

  /** @scenario "A WITH expression named like a column a filter reads is refused" */
  it.each(["label", "array", "has", "splitByChar"])(
    "keeps a WITH expression named %s, which no filter reads as a column",
    (name) => {
      const sql = `WITH 1 AS ${name} SELECT count() FROM gateway_budget_ledger`;

      expect(scoped({ sql })).toContain(MEMBERS_OUT);
    },
  );

  /** @scenario "A WITH expression named like a column a filter reads is refused" */
  it("keeps a WITH expression named like a column only another dataset's filter reads", () => {
    const sql = "WITH 'x' AS BudgetId SELECT count() FROM gateway_request_spend";

    expect(scoped({ sql })).toContain(KEYS_OUT);
  });

  /** @scenario "A WITH expression named like a column a filter reads is refused" */
  it("keeps one on an unfiltered read", () => {
    const unfiltered = "WITH 'x' AS VirtualKeyId SELECT count() FROM traces";

    expect(scoped({ sql: unfiltered })).toBe(unfiltered);
  });
});
