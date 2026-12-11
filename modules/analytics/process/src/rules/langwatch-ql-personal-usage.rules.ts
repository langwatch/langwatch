/**
 * The gateway spend views and the filters keeping them to the keys, budgets and members a reader
 * may see, keyed as `scopeLangWatchQL` keys a view reference. The hidden ids travel as bound
 * parameters, never in the statement (specs/lwql/gateway-personal-usage.feature).
 */
import { qualifyTableName } from "./langwatch-ql-policy.rules.ts";

/** The keys, budgets and members whose rows a reader does not see. */
export type HiddenPersonalUsage = Readonly<{
  virtualKeyIds: readonly string[];
  budgetIds: readonly string[];
  principalUserIds: readonly string[];
}>;

/** What a run reading gateway spend adds: a predicate per view, and the lists they bind. */
export type PersonalUsageScope = Readonly<{
  rowFilters: ReadonlyMap<string, string>;
  parameters: Readonly<Record<string, readonly string[]>>;
}>;

/** The scope of a run that reads no gateway spend, or whose reader sees all of it. */
export const NO_PERSONAL_USAGE_SCOPE: PersonalUsageScope = {
  rowFilters: new Map(),
  parameters: {},
};

/** The parameters the hidden lists bind to; a caller may neither declare nor supply them. */
export const LWQL_HIDDEN_KEYS_PARAMETER = "lwql_hidden_keys";
export const LWQL_HIDDEN_BUDGETS_PARAMETER = "lwql_hidden_budgets";
export const LWQL_HIDDEN_PRINCIPALS_PARAMETER = "lwql_hidden_principals";
export const LWQL_HIDDEN_USAGE_PARAMETERS = [
  LWQL_HIDDEN_KEYS_PARAMETER,
  LWQL_HIDDEN_BUDGETS_PARAMETER,
  LWQL_HIDDEN_PRINCIPALS_PARAMETER,
] as const;

/** A GROUP bucket's member: its ScopeId is `<groupId>:<userId>`, then `|provider:<key>` if any. */
const GROUP_MEMBER = "splitByChar(':', splitByChar('|', ScopeId)[1])[2]";

type HiddenList = keyof HiddenPersonalUsage;

/** One way a view names whose row it is: the list it is checked against, and the predicate. */
type Exclusion = Readonly<{ list: HiddenList; parameter: string; predicate: string }>;

const array = (parameter: string) => `{${parameter}:Array(String)}`;

const KEYS: Exclusion = {
  list: "virtualKeyIds",
  parameter: LWQL_HIDDEN_KEYS_PARAMETER,
  predicate: `NOT has(${array(LWQL_HIDDEN_KEYS_PARAMETER)}, VirtualKeyId)`,
};
const BUDGETS: Exclusion = {
  list: "budgetIds",
  parameter: LWQL_HIDDEN_BUDGETS_PARAMETER,
  predicate: `NOT has(${array(LWQL_HIDDEN_BUDGETS_PARAMETER)}, BudgetId)`,
};
const HIDDEN_PRINCIPALS = array(LWQL_HIDDEN_PRINCIPALS_PARAMETER);
const GROUP_MEMBERS: Exclusion = {
  list: "principalUserIds",
  parameter: LWQL_HIDDEN_PRINCIPALS_PARAMETER,
  predicate: `NOT (Scope = 'GROUP' AND has(${HIDDEN_PRINCIPALS}, ${GROUP_MEMBER}))`,
};

/** What each gateway spend view leaves out; request spend has no budget, totals no key. */
const PERSONAL_USAGE_EXCLUSIONS: Readonly<Record<string, readonly Exclusion[]>> = {
  gateway_request_spend: [KEYS],
  gateway_budget_ledger: [KEYS, BUDGETS, GROUP_MEMBERS],
  gateway_budget_totals: [BUDGETS, GROUP_MEMBERS],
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
 * The filter per gateway spend view and the lists it binds; a view with nothing to leave out gets
 * no filter, and an empty list binds nothing.
 */
export function personalUsageScope({
  database,
  hidden,
}: {
  database: string;
  hidden: HiddenPersonalUsage;
}): PersonalUsageScope {
  const rowFilters = new Map<string, string>();
  const parameters: Record<string, readonly string[]> = {};
  for (const { qualified, exclusions } of personalUsageViews({ database })) {
    const applied = exclusions.filter(({ list }) => hidden[list].length > 0);
    for (const { list, parameter } of applied) parameters[parameter] = [...hidden[list]];
    if (applied.length > 0) {
      rowFilters.set(qualified, applied.map(({ predicate }) => predicate).join(" AND "));
    }
  }
  return { rowFilters, parameters };
}

/** Whether a caller claims one of the hidden lists' parameter names. */
export type CallerHiddenUsageParameterCheck =
  | { readonly kind: "clean" }
  | { readonly kind: "claims"; readonly name: string };

/**
 * The hidden-list parameter a caller's statement declares or its request supplies: the run binds
 * those names itself, and a declared one would hand the caller the list.
 */
export function checkCallerHiddenUsageParameter({
  declared,
  supplied,
}: {
  declared: readonly { name: string }[];
  supplied?: Readonly<Record<string, unknown>> | undefined;
}): CallerHiddenUsageParameterCheck {
  const names = [...declared.map(({ name }) => name), ...Object.keys(supplied ?? {})];
  const claimed = new Set(names.map((name) => name.toLowerCase()));
  for (const name of LWQL_HIDDEN_USAGE_PARAMETERS) {
    if (claimed.has(name)) return { kind: "claims", name };
  }
  return { kind: "clean" };
}
