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
  TriggerValueAlertActionError,
  TriggerValueAlertRuleError,
  VALUE_ALERT_MAX_GROUPS,
  parseValueAlertRule,
  type TriggerAction,
  type TriggerMatchPlan,
  type TriggerValueOutput,
  type ValueAlertRule,
} from "@langwatch/automation-contract";
import type { Instant } from "@langwatch/time";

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
 * The statement one check runs: an evaluations statement gets the origin guard ANDed onto its
 * first condition, and every statement asks one row past the group limit, so a result too large
 * is told without reading it all.
 */
export function valueAlertStatement({
  sql,
  plan,
}: {
  sql: string;
  plan: TriggerMatchPlan;
}): string {
  const body = sql.trim().replace(/;\s*$/, "");
  const guarded = plan.subject === "evaluations" ? withOriginGuard({ sql: body, plan }) : body;
  return `${guarded}\nLIMIT ${VALUE_ALERT_MAX_GROUPS + 1}`;
}

function withOriginGuard({ sql, plan }: { sql: string; plan: TriggerMatchPlan }): string {
  const first = plan.conditions.find((condition) => !condition.added);
  const where = /\b(PRE)?WHERE\b/i.exec(sql);
  if (!first || !where) return sql;
  const at = sql.indexOf(first.text, where.index);
  if (at < 0) return sql;
  const guarded = `${TRIGGER_EVALUATION_ORIGIN_GUARD} AND (${first.text})`;
  return `${sql.slice(0, at)}${guarded}${sql.slice(at + first.text.length)}`;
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

/** What one group's check decides. */
export type ValueAlertGroupDecision =
  | "not_enough_results"
  | "fire"
  | "already_firing"
  | "cooling_down"
  | "resolve"
  | "not_breached";

/**
 * Too few results, or no value, decide nothing: an open incident stays open. A breach opens an
 * incident unless the group resolved one less than `cooldownMinutes` ago; recovery resolves it.
 */
export function decideValueAlertGroup({
  group,
  rule,
  isOpen,
  lastResolvedAt,
  now,
}: {
  group: Pick<ValueAlertGroup, "value" | "count">;
  rule: Pick<ValueAlertRule, "operator" | "threshold" | "minResults" | "cooldownMinutes">;
  isOpen: boolean;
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
  if (isOpen) return breached ? "already_firing" : "resolve";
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
 * The rule a value query fires by: the stated one, else the stored one. A value alert only
 * notifies and always has a rule; anything else refuses a stated rule.
 */
export function readValueAlertRule(input: {
  isValue: boolean;
  action: TriggerAction;
  stated: ValueAlertRule | undefined;
  stored: Record<string, unknown> | undefined;
}): ValueAlertRule | Record<string, never> {
  if (!input.isValue) {
    if (input.stated !== undefined) {
      throw new TriggerValueAlertRuleError({ reason: "not_a_value_query" });
    }
    return {};
  }
  assertValueAlertAction({ action: input.action });
  const rule = input.stated ?? parseValueAlertRule(input.stored);
  if (!rule) throw new TriggerValueAlertRuleError({ reason: "missing" });
  return rule;
}
