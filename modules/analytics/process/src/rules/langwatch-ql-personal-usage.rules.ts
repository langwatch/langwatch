/**
 * The gateway spend views and the filters keeping them to the keys and budgets a reader may see,
 * keyed as `scopeLangWatchQL` keys a view reference (specs/lwql/gateway-personal-usage.feature).
 */
import { qualifyTableName } from "./langwatch-ql-policy.rules.ts";
import { clickHouseLiteral } from "./langwatch-ql-sql-literal.rules.ts";

/** The keys and budgets whose rows a reader does not see. */
export type HiddenPersonalUsage = Readonly<{
  virtualKeyIds: readonly string[];
  budgetIds: readonly string[];
}>;

/** The columns each gateway spend view names a row's key and budget by; totals have no key. */
const PERSONAL_USAGE_COLUMNS: Readonly<Record<string, { key?: string; budget?: string }>> = {
  gateway_request_spend: { key: "VirtualKeyId" },
  gateway_budget_ledger: { key: "VirtualKeyId", budget: "BudgetId" },
  gateway_budget_totals: { budget: "BudgetId" },
};

/** Each gateway spend view, qualified in `database`, with its columns. */
function personalUsageViews({ database }: { database: string }) {
  return Object.entries(PERSONAL_USAGE_COLUMNS).map(([table, columns]) => ({
    qualified: qualifyTableName({ table, defaultDatabase: database }),
    columns,
  }));
}

/** Whether a statement reading `tables` (qualified, lowercased) reads any gateway spend view. */
export function readsPersonalUsage({
  database,
  tables,
}: {
  database: string;
  tables: readonly string[];
}): boolean {
  return personalUsageViews({ database }).some(({ qualified }) => tables.includes(qualified));
}

/** `column NOT IN (…)`, or none for an empty list. */
function notIn({ column, ids }: { column: string | undefined; ids: readonly string[] }): string[] {
  if (column === undefined || ids.length === 0) return [];
  return [`${column} NOT IN (${ids.map((id) => clickHouseLiteral(id)).join(", ")})`];
}

/** The filter per gateway spend view; a view with nothing to leave out gets none. */
export function personalUsageRowFilters({
  database,
  hidden,
}: {
  database: string;
  hidden: HiddenPersonalUsage;
}): ReadonlyMap<string, string> {
  const filters = new Map<string, string>();
  for (const { qualified, columns } of personalUsageViews({ database })) {
    const clauses = [
      ...notIn({ column: columns.key, ids: hidden.virtualKeyIds }),
      ...notIn({ column: columns.budget, ids: hidden.budgetIds }),
    ];
    if (clauses.length > 0) filters.set(qualified, clauses.join(" AND "));
  }
  return filters;
}
