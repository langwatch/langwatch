/**
 * The gateway spend views and the filters keeping them to the keys, budgets and GROUP buckets a
 * reader may see, keyed as `scopeLangWatchQL` keys a view reference. The hidden ids and the reader
 * travel as bound parameters, never in the statement (specs/lwql/gateway-personal-usage.feature).
 */
import {
  LWQL_HIDDEN_BUDGETS_PARAMETER,
  LWQL_HIDDEN_KEYS_PARAMETER,
  LWQL_READER_USER_PARAMETER,
} from "@langwatch/analytics-contract";

import { qualifyTableName } from "./langwatch-ql-policy.rules.ts";
import type { RowNarrowing } from "./langwatch-ql-query-scope.rules.ts";

/** What a run's reader may not see of gateway spend, across its projects' organizations. */
export type HiddenPersonalUsage = Readonly<{
  virtualKeyIds: readonly string[];
  budgetIds: readonly string[];
  /** Whether every GROUP bucket but the reader's own is left out: unless the reader sees others. */
  hidesOtherMembers: boolean;
  /** The user whose GROUP buckets stay; '' for a run with no single person behind it. */
  readerUserId: string;
}>;

/** A value the filters bind: a hidden list, or the reader. */
type BoundValue = string | readonly string[];

/** What a run reading gateway spend adds: a predicate per view, and the values they bind. */
export type PersonalUsageScope = Readonly<{
  rowFilters: ReadonlyMap<string, RowNarrowing>;
  parameters: Readonly<Record<string, BoundValue>>;
}>;

/** The scope of a run that reads no gateway spend, or whose reader sees all of it. */
export const NO_PERSONAL_USAGE_SCOPE: PersonalUsageScope = {
  rowFilters: new Map(),
  parameters: {},
};

/**
 * A GROUP bucket's member: its ScopeId is `<groupId>:<userId>`, then `|provider:<key>` if any, as
 * `groupBucketScopeId` and `bucketScopeIdFor` build it in the gateway contract's
 * gateway.budget-bucket-scope.ts. A change to that format changes this parser with it.
 */
const GROUP_MEMBER = "splitByChar(':', splitByChar('|', ScopeId)[1])[2]";

/** The ledger's Scope for a GROUP bucket, as the gateway's ledger writer stores it. */
const GROUP_SCOPE = "group";

/** One way a view names whose row it is: when it applies, what it binds, and the predicate. */
type Exclusion = Readonly<{
  appliesTo: (hidden: HiddenPersonalUsage) => boolean;
  bind: (hidden: HiddenPersonalUsage) => Readonly<Record<string, BoundValue>>;
  narrowing: RowNarrowing;
}>;

const array = (parameter: string) => `{${parameter}:Array(String)}`;

const KEYS: Exclusion = {
  appliesTo: ({ virtualKeyIds }) => virtualKeyIds.length > 0,
  bind: ({ virtualKeyIds }) => ({ [LWQL_HIDDEN_KEYS_PARAMETER]: [...virtualKeyIds] }),
  narrowing: {
    sql: `NOT has(${array(LWQL_HIDDEN_KEYS_PARAMETER)}, VirtualKeyId)`,
    columns: ["VirtualKeyId"],
  },
};
const BUDGETS: Exclusion = {
  appliesTo: ({ budgetIds }) => budgetIds.length > 0,
  bind: ({ budgetIds }) => ({ [LWQL_HIDDEN_BUDGETS_PARAMETER]: [...budgetIds] }),
  narrowing: {
    sql: `NOT has(${array(LWQL_HIDDEN_BUDGETS_PARAMETER)}, BudgetId)`,
    columns: ["BudgetId"],
  },
};
const READER = `{${LWQL_READER_USER_PARAMETER}:String}`;

/**
 * An allow-list: a member no list names, one holding no key among them, is still left out. A run
 * with no reader ('') keeps no bucket, even one whose ScopeId parses to an empty member.
 */
const OTHER_MEMBERS: Exclusion = {
  appliesTo: ({ hidesOtherMembers }) => hidesOtherMembers,
  bind: ({ readerUserId }) => ({ [LWQL_READER_USER_PARAMETER]: readerUserId }),
  narrowing: {
    sql: `NOT (Scope = '${GROUP_SCOPE}' AND (${READER} = '' OR ${GROUP_MEMBER} != ${READER}))`,
    columns: ["Scope", "ScopeId"],
  },
};

/** What each gateway spend view leaves out; request spend has no budget, totals no key. */
const PERSONAL_USAGE_EXCLUSIONS: Readonly<Record<string, readonly Exclusion[]>> = {
  gateway_request_spend: [KEYS],
  gateway_budget_ledger: [KEYS, BUDGETS, OTHER_MEMBERS],
  gateway_budget_totals: [BUDGETS, OTHER_MEMBERS],
};

/** Each gateway spend view, qualified in `database`, with what it leaves out. */
function personalUsageViews({ database }: { database: string }) {
  return Object.entries(PERSONAL_USAGE_EXCLUSIONS).map(([table, exclusions]) => ({
    qualified: qualifyTableName({ table, defaultDatabase: database }),
    exclusions,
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

/**
 * The filter per gateway spend view and the values it binds; a view with nothing to leave out
 * gets no filter, and an exclusion that does not apply binds nothing.
 */
export function personalUsageScope({
  database,
  hidden,
}: {
  database: string;
  hidden: HiddenPersonalUsage;
}): PersonalUsageScope {
  const rowFilters = new Map<string, RowNarrowing>();
  const parameters: Record<string, BoundValue> = {};
  for (const { qualified, exclusions } of personalUsageViews({ database })) {
    const applied = exclusions.filter(({ appliesTo }) => appliesTo(hidden));
    for (const { bind } of applied) Object.assign(parameters, bind(hidden));
    if (applied.length === 0) continue;
    rowFilters.set(qualified, {
      sql: applied.map(({ narrowing }) => narrowing.sql).join(" AND "),
      columns: applied.flatMap(({ narrowing }) => narrowing.columns),
    });
  }
  return { rowFilters, parameters };
}
