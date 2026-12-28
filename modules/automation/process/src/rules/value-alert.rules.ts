/**
 * The pure half of an alert on a query's value: when it is due, the window it reads, the groups
 * its result holds and what each group's check decides.
 * Spec: specs/trigger-query-value-alerts.feature.
 */
import {
  evaluateCustomGraphThreshold,
  NOTIFY_TRIGGER_ACTIONS,
  TRIGGER_EVALUATION_ORIGIN_GUARD,
  TRIGGER_VALUE_COLUMN,
  TRIGGER_VALUE_COUNT_COLUMN,
  TriggerQueryConflictError,
  TriggerValueAlertActionError,
  TriggerValueAlertRuleError,
  VALUE_ALERT_MAX_GROUPS,
  VALUE_ALERT_RULE_KEYS,
  isBatchAlertRule,
  parseValueAlertRule,
  type Trigger,
  type TriggerAction,
  type TriggerMatchPlan,
  type TriggerValueOutput,
  type ValueAlertRule,
  type ValueAlertRuleWire,
} from "@langwatch/automation-contract";
import type { Instant } from "@langwatch/time";
import type { TraceOutgoingMarker } from "@langwatch/trace-contract";

import { findGraphAlertRule } from "./automation-public-api.rules.ts";
import { withAddedConditions } from "./trigger-statement.rules.ts";

const MINUTE_MS = 60_000;

/** A trigger whose condition is a value query: the value sweep checks it, never the graph path. */
export function isValueQueryTrigger(trigger: {
  query?: string | null;
  matchPlan?: TriggerMatchPlan | null;
}): boolean {
  return !!trigger.query && trigger.matchPlan?.shape === "value";
}

/**
 * The views publish their freshness only as prose ("seconds behind ingestion"), so a check reads
 * up to one minute ago: the last minute is not undercounted while it is still being projected.
 */
export const VALUE_ALERT_FRESHNESS_HOLD_BACK_MS = MINUTE_MS;

/** How often a value alert is checked: a twelfth of its window, at most once a minute. */
export function valueAlertCheckIntervalMs({ timePeriod }: { timePeriod: number }): number {
  return Math.max(MINUTE_MS, (timePeriod * MINUTE_MS) / 12);
}

/** Whether a value alert last checked at `lastCheckedAt` is due again at `now`. */
export function isValueAlertDue({
  lastCheckedAt,
  now,
  timePeriod,
}: {
  lastCheckedAt: Instant | null;
  now: Instant;
  timePeriod: number;
}): boolean {
  if (lastCheckedAt === null) return true;
  const elapsed = now.epochMilliseconds - lastCheckedAt.epochMilliseconds;
  return elapsed >= valueAlertCheckIntervalMs({ timePeriod });
}

/** The window one check binds to the period parameters, its end held back by the freshness. */
export function valueAlertWindow({ now, timePeriod }: { now: Instant; timePeriod: number }): {
  start: Instant;
  end: Instant;
} {
  const end = now.subtract({ milliseconds: VALUE_ALERT_FRESHNESS_HOLD_BACK_MS });
  return { start: end.subtract({ milliseconds: timePeriod * MINUTE_MS }), end };
}

/**
 * The statement one check runs: an evaluations statement gets the origin guard, a statement bound
 * only from the period start gets the held-back end too, both ANDed onto its first condition. It
 * asks one row past the group limit, so a result too large is told without reading it all.
 */
export function valueAlertStatement({
  sql,
  plan,
}: {
  sql: string;
  plan: TriggerMatchPlan;
}): string {
  const body = sql.trim().replace(/;\s*$/, "");
  const extra = [
    ...(plan.subject === "evaluations" ? [TRIGGER_EVALUATION_ORIGIN_GUARD] : []),
    ...windowEndBound({ sql: body, plan }),
  ];
  const bounded = extra.length === 0 ? body : withAddedConditions({ sql: body, plan, extra });
  return `${bounded}\nLIMIT ${VALUE_ALERT_MAX_GROUPS + 1}`;
}

const PERIOD_START_BOUND =
  /^\s*`?([A-Za-z_]\w*)`?\s*>=?\s*\{\s*dashboard_context_period_start\s*:\s*([^}]+?)\s*\}\s*$/;

/** `<column> < {period_end}` for a statement bound only by `<column> >= {period_start}`. */
function windowEndBound({ sql, plan }: { sql: string; plan: TriggerMatchPlan }): string[] {
  if (sql.includes("dashboard_context_period_end")) return [];
  for (const condition of plan.conditions) {
    const bound = condition.kind === "period" ? PERIOD_START_BOUND.exec(condition.text) : null;
    if (bound) return [`${bound[1]} < {dashboard_context_period_end:${bound[2]}}`];
  }
  return [];
}

/** One group of a value statement's result: "" names the one group of an ungrouped statement. */
export type ValueAlertGroup = Readonly<{
  key: string;
  label: string;
  value: number | null;
  count: number | null;
}>;

export type ValueAlertGroups =
  | Readonly<{ kind: "groups"; groups: ValueAlertGroup[] }>
  | Readonly<{ kind: "too_large"; rows: number }>;

function coerceNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

function groupValueText(value: unknown): string {
  if (value === null || typeof value !== "object") return String(value);
  return JSON.stringify(value);
}

/** The groups a result holds, keyed by the plan's group columns in order. */
export function valueAlertGroupsOf({
  rows,
  output,
}: {
  rows: readonly Record<string, unknown>[];
  output: TriggerValueOutput;
}): ValueAlertGroups {
  if (rows.length > VALUE_ALERT_MAX_GROUPS) return { kind: "too_large", rows: rows.length };
  const groups = rows.map((row) => {
    const pairs = output.groupBy.map((column) => [column, row[column] ?? null] as const);
    return {
      key: pairs.length === 0 ? "" : JSON.stringify(pairs),
      label: pairs.map(([column, value]) => `${column}=${groupValueText(value)}`).join(", "),
      value: coerceNumber(row[TRIGGER_VALUE_COLUMN]),
      count: output.counts ? coerceNumber(row[TRIGGER_VALUE_COUNT_COLUMN]) : null,
    };
  });
  return { kind: "groups", groups };
}

/**
 * The groups with every label the project's privacy rules hide marked. The key stays as stored: it
 * tells one group's incident from another's and is never shown.
 */
export function redactGroupLabels({
  groups,
  output,
  readable,
  marker,
}: {
  groups: readonly ValueAlertGroup[];
  output: TriggerValueOutput;
  /** Each group's label as an unknown reader may see it; empty when that could not be read. */
  readable: readonly { derivedText: string }[];
  marker: TraceOutgoingMarker;
}): ValueAlertGroup[] {
  const hidden = output.groupBy.map((column) => `${column}=${marker}`).join(", ");
  return groups.map((group, index) =>
    readable[index]?.derivedText === group.label ? group : { ...group, label: hidden },
  );
}

/** What one group's check decides. */
export type ValueAlertGroupDecision =
  | "not_enough_results"
  | "fire"
  | "already_firing"
  | "cooling_down"
  | "resolve"
  | "not_breached"
  /** A fire whose notification failed: recorded, and tried again at the next due check. */
  | "not_delivered";

/**
 * Too few results, or no value, decide nothing: an open incident stays open. A breach opens an
 * incident unless the group resolved one less than `cooldownMinutes` ago; recovery resolves it.
 * An open incident whose notification never went out fires again while the breach lasts.
 */
export function decideValueAlertGroup({
  group,
  rule,
  isOpen,
  isSendPending = false,
  lastResolvedAt,
  now,
}: {
  group: Pick<ValueAlertGroup, "value" | "count">;
  rule: Pick<ValueAlertRule, "operator" | "threshold" | "minResults" | "cooldownMinutes">;
  isOpen: boolean;
  isSendPending?: boolean;
  lastResolvedAt: Instant | null;
  now: Instant;
}): ValueAlertGroupDecision {
  if (group.value === null) return "not_enough_results";
  if (group.count !== null && group.count < rule.minResults) return "not_enough_results";
  const { breached } = evaluateCustomGraphThreshold({
    value: group.value,
    threshold: rule.threshold,
    operator: rule.operator,
  });
  if (isOpen && !breached) return "resolve";
  if (isOpen) return isSendPending ? "fire" : "already_firing";
  if (!breached) return "not_breached";
  const cooling =
    lastResolvedAt !== null &&
    now.epochMilliseconds - lastResolvedAt.epochMilliseconds < rule.cooldownMinutes * MINUTE_MS;
  return cooling ? "cooling_down" : "fire";
}

/** A value alert notifies: refused on any other action. */
export function assertValueAlertAction({ action }: { action: TriggerAction }): void {
  if (!NOTIFY_TRIGGER_ACTIONS.has(action)) throw new TriggerValueAlertActionError({ action });
}

/**
 * A value alert's stored actionParams: the base with every earlier rule key dropped, then the
 * rule, so a batch rule never keeps a `timePeriod` an earlier release would sweep (ADR-263).
 */
export function valueAlertActionParams({
  base,
  rule,
}: {
  base: Record<string, unknown> | undefined;
  rule: Readonly<Record<string, unknown>>;
}): Record<string, unknown> {
  if (!("operator" in rule)) return { ...base, ...rule };
  const kept = Object.entries(base ?? {}).filter(
    ([key]) => !(VALUE_ALERT_RULE_KEYS as readonly string[]).includes(key),
  );
  return { ...Object.fromEntries(kept), ...rule };
}

/**
 * A value alert's actionParams after an update: nothing when neither half changes, so the column
 * is never rewritten from a stale read; the stored delivery when only the rule changes; else the
 * new delivery, with a graph alert's own rule kept beside the value rule.
 */
export function valueAlertActionParamsUpdate(input: {
  stored: Trigger;
  plan: TriggerMatchPlan | null | undefined;
  matchPlan: TriggerMatchPlan | null | undefined;
  /** The evaluation the trigger follows once this update is stored. */
  monitorId: string | null;
  input: { valueAlert?: ValueAlertRuleWire; actionParams?: unknown };
  delivery: Record<string, unknown> | undefined;
}): { actionParams?: Record<string, unknown> } {
  const { stored, plan, delivery } = input;
  const valueRule = readValueAlertRule({
    isValue: plan?.shape === "value",
    action: stored.action,
    stated: input.input.valueAlert,
    stored: stored.actionParams,
    owner: { monitorId: input.monitorId, customGraphId: stored.customGraphId },
  });
  if (delivery === undefined) {
    const isUnchanged = input.matchPlan === undefined && input.input.valueAlert === undefined;
    return isUnchanged
      ? {}
      : { actionParams: valueAlertActionParams({ base: stored.actionParams, rule: valueRule }) };
  }
  const graphRule = stored.customGraphId !== null ? findGraphAlertRule(stored) : undefined;
  return {
    actionParams: valueAlertActionParams({ base: { ...graphRule, ...delivery }, rule: valueRule }),
  };
}

/**
 * The rule a value query fires by: the stated one, else the stored one. A value alert only
 * notifies and always has a rule; anything else refuses a stated rule. A batch rule follows the
 * trigger's own online evaluation, so it needs a monitorId and no graph.
 */
export function readValueAlertRule(input: {
  isValue: boolean;
  action: TriggerAction;
  stated: ValueAlertRuleWire | undefined;
  stored: Record<string, unknown> | undefined;
  owner: { monitorId: string | null; customGraphId: string | null };
}): ValueAlertRule | Record<string, never> {
  if (!input.isValue) {
    if (input.stated !== undefined) {
      throw new TriggerValueAlertRuleError({ reason: "not_a_value_query" });
    }
    return {};
  }
  assertValueAlertAction({ action: input.action });
  const rule = parseValueAlertRule(input.stated ?? input.stored);
  if (!rule) throw new TriggerValueAlertRuleError({ reason: "missing" });
  const { monitorId, customGraphId } = input.owner;
  if (isBatchAlertRule(rule) && (!monitorId || customGraphId)) {
    throw new TriggerValueAlertRuleError({ reason: "batch_without_evaluation" });
  }
  return rule;
}

/** A value query's rule is its valueAlert; a graph rule shares its operator and threshold. */
export function assertNoGraphRuleBesideValue({
  plan,
  graphAlert,
}: {
  plan: TriggerMatchPlan | null | undefined;
  graphAlert: unknown;
}): void {
  if (plan?.shape === "value" && graphAlert !== undefined) {
    throw new TriggerQueryConflictError({ field: "graphAlert" });
  }
}

/** Value expressions with a name a reader knows, matched on the expression with spaces removed. */
const NAMED_VALUES: readonly (readonly [RegExp, string])[] = [
  [/^countIf\(Passed=1\)\/count\(\)$/i, "pass rate"],
  [/^countIf\(Passed=0\)\/count\(\)$/i, "fail rate"],
  [/^avg\(Score\)$/i, "average score"],
  [/^count\(\)$/i, "count"],
];

const VALUE_ITEM = new RegExp(String.raw`^([\s\S]+?)\s+AS\s+${TRIGGER_VALUE_COLUMN}$`, "i");

type BracketScan = { depth: number; quote: string | undefined; escaped: boolean };

/** Moves the scan past one character; true when it is a comma outside brackets and quotes. */
function isTopLevelComma(scan: BracketScan, char: string): boolean {
  if (scan.quote) {
    if (scan.escaped) scan.escaped = false;
    else if (char === "\\") scan.escaped = true;
    else if (char === scan.quote) scan.quote = undefined;
    return false;
  }
  if ("'\"`".includes(char)) scan.quote = char;
  else if ("([".includes(char)) scan.depth += 1;
  else if (")]".includes(char)) scan.depth -= 1;
  return char === "," && scan.depth === 0;
}

/** Whether the select list ends here: a FROM outside brackets and quotes, after a space. */
function isListEnd({ scan, list, index }: { scan: BracketScan; list: string; index: number }) {
  if (scan.quote || scan.depth !== 0 || !/\s/.test(list.charAt(index - 1))) return false;
  return /^FROM\b/i.test(list.slice(index));
}

/** The select list's items, split at commas outside brackets and quotes; empty when unclosed. */
function selectItemsOf(statement: string): string[] {
  const start = /\bSELECT\s+/i.exec(statement);
  if (!start) return [];
  const scan: BracketScan = { depth: 0, quote: undefined, escaped: false };
  const list = statement.slice(start.index + start[0].length);
  const items: string[] = [];
  let item = "";
  for (let index = 0; index < list.length; index += 1) {
    if (isListEnd({ scan, list, index })) return [...items, item.trim()];
    const char = list.charAt(index);
    if (isTopLevelComma(scan, char)) {
      items.push(item.trim());
      item = "";
    } else {
      item += char;
    }
  }
  return scan.quote || scan.depth !== 0 ? [] : [...items, item.trim()];
}

/** What a value statement's value is, such as "pass rate"; the expression itself otherwise. */
export function valueAlertMetricName({ statement }: { statement: string }): string {
  const expression = selectItemsOf(statement)
    .map((item) => VALUE_ITEM.exec(item)?.[1]?.trim())
    .find((found) => !!found);
  if (!expression) return TRIGGER_VALUE_COLUMN;
  const compact = expression.replace(/\s+/g, "");
  const named = NAMED_VALUES.find(([pattern]) => pattern.test(compact));
  return named ? named[1] : expression;
}

/** The metric label an alert's notification shows: the value's name, and its group when grouped. */
export function valueAlertMetricLabel({
  statement,
  groupLabel,
}: {
  statement: string;
  groupLabel: string;
}): string {
  const name = valueAlertMetricName({ statement });
  return groupLabel === "" ? name : `${name} (${groupLabel})`;
}
