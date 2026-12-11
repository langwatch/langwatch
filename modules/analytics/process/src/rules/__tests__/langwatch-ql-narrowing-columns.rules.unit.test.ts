/**
 * Each narrowing names every column its predicate reads, so the refusal of a WITH expression
 * spelt like one of them misses none: the gateway spend filters and the member windows.
 * @see specs/lwql/gateway-personal-usage.feature
 */
import type { LangWatchQLMemberWindow } from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import { personalUsageScope } from "../langwatch-ql-personal-usage.rules.ts";
import { buildWindowPredicates, type RowNarrowing } from "../langwatch-ql-query-scope.rules.ts";
import { LWQL_VIEW_CATALOG } from "../lwql-view-catalog.rules.ts";

const DATABASE = "analytics";
const KEYWORDS = new Set(["and", "from", "in", "is", "not", "null", "or", "select", "where"]);
const NAME = "[A-Za-z_][A-Za-z0-9_]*";

/**
 * The names `sql` reads as columns: its words less quoted literals, `{…}` placeholders, call
 * heads, keywords and `database.table` names.
 */
function columnsRead(sql: string): string[] {
  const words =
    sql
      .replace(/'(?:[^'\\]|\\.)*'/g, " ")
      .replace(/\{[^}]*\}/g, " ")
      .replace(new RegExp(`${NAME}\\s*\\(`, "g"), "(")
      .replace(new RegExp(`${NAME}\\.${NAME}`, "g"), " ")
      .match(new RegExp(NAME, "g")) ?? [];
  return [...new Set(words)].filter((word) => !KEYWORDS.has(word.toLowerCase()));
}

/** Asserts `narrowing` names each column its SQL reads, and that it reads at least one. */
function expectColumnsCovered(narrowing: RowNarrowing | undefined): void {
  if (!narrowing) throw new Error("no narrowing was built for the view");
  const read = columnsRead(narrowing.sql);

  expect(read.length).toBeGreaterThan(0);
  expect(narrowing.columns).toEqual(expect.arrayContaining(read));
}

describe("given the gateway spend filters for a reader with keys, budgets and members hidden", () => {
  const { rowFilters } = personalUsageScope({
    database: DATABASE,
    hidden: {
      virtualKeyIds: ["vk-ben"],
      budgetIds: ["bdg-ben"],
      hidesOtherMembers: true,
      readerUserId: "usr-ana",
    },
  });

  /** @scenario "A WITH expression named like a column a filter reads is refused" */
  it.each(["gateway_request_spend", "gateway_budget_ledger", "gateway_budget_totals"])(
    "names every column the %s filter reads",
    (view) => {
      expectColumnsCovered(rowFilters.get(`${DATABASE}.${view}`));
    },
  );
});

describe("given member windows for a whole-history member and a dated one", () => {
  const WHOLE: LangWatchQLMemberWindow = { projectId: "project_a", from: 0 };
  const DATED: LangWatchQLMemberWindow = {
    projectId: "project_b",
    from: Date.parse("2026-03-01T00:00:00.000Z"),
  };
  const windows = buildWindowPredicates({
    views: LWQL_VIEW_CATALOG,
    database: DATABASE,
    memberWindows: [WHOLE, DATED],
    timeWindow: { start: "2026-03-01T00:00:00.000Z", end: "2026-03-08T00:00:00.000Z" },
  });

  /** @scenario "A WITH expression named like a column a filter reads is refused" */
  it.each([
    ["a dated view", "traces"],
    ["an evaluation view", "evaluations"],
    ["a fanned-out view", "gateway_budgets"],
  ])("names every column the window on %s reads", (_kind, view) => {
    expectColumnsCovered(windows.get(`${DATABASE}.${view}`));
  });
});
