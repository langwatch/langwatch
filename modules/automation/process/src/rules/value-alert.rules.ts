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
  TriggerQueryInvalidError,
  TriggerValueAlertActionError,
  TriggerValueAlertRuleError,
  VALUE_ALERT_MAX_GROUPS,
  parseValueAlertRule,
  type Trigger,
  type TriggerAction,
  type TriggerMatchPlan,
  type TriggerValueOutput,
  type ValueAlertRule,
} from "@langwatch/automation-contract";
import type { Instant } from "@langwatch/time";

import { findGraphAlertRule } from "./automation-public-api.rules.ts";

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
  const bounded = extra.length === 0 ? body : withConditions({ sql: body, plan, extra });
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

/** ANDs `extra` onto the first condition, found after the top-level WHERE, not in a comment. */
function withConditions(input: { sql: string; plan: TriggerMatchPlan; extra: string[] }): string {
  const { sql, plan, extra } = input;
  const first = plan.conditions.find((condition) => !condition.added);
  if (!first) return throwWhereNotFound();
  const at = getFirstConditionAt({ sql, text: first.text });
  const bounded = `${extra.join(" AND ")} AND (${first.text})`;
  return `${sql.slice(0, at)}${bounded}${sql.slice(at + first.text.length)}`;
}

function throwWhereNotFound(): never {
  throw new TriggerQueryInvalidError({
    issue: "WHERE_NOT_FOUND",
    message: "its first condition could not be found after its WHERE to bound it.",
  });
}

/** Where `text` starts right after the top-level (PRE)WHERE, past blanks and comments. */
function getFirstConditionAt({ sql, text }: { sql: string; text: string }): number {
  const start = getTopLevelWhereEnd(sql);
  let at = start;
  for (
    let next = skipBlank({ sql, index: at });
    next !== at;
    next = skipBlank({ sql, index: at })
  ) {
    at = next;
  }
  if (!sql.startsWith(text, at)) throwWhereNotFound();
  return at;
}

/** The index just past the statement's own (PRE)WHERE keyword, outside strings and comments. */
function getTopLevelWhereEnd(sql: string): number {
  let depth = 0;
  for (let index = 0; index < sql.length;) {
    const skipped = skipQuotedOrComment({ sql, index });
    if (skipped !== index) {
      index = skipped;
      continue;
    }
    depth += DEPTH_STEP[sql[index] ?? ""] ?? 0;
    const keyword = depth === 0 ? /^(?:PRE)?WHERE\b/i.exec(sql.slice(index)) : null;
    if (keyword && !/\w/.test(sql[index - 1] ?? "")) return index + keyword[0].length;
    index++;
  }
  return throwWhereNotFound();
}

const DEPTH_STEP: Readonly<Record<string, number>> = { "(": 1, ")": -1 };

function skipBlank({ sql, index }: { sql: string; index: number }): number {
  if (/\s/.test(sql[index] ?? "")) return index + 1;
  const char = sql[index];
  return char === "-" || char === "/" ? skipQuotedOrComment({ sql, index }) : index;
}

/** The index past a quoted string, a quoted name or a comment starting at `index`, else `index`. */
function skipQuotedOrComment({ sql, index }: { sql: string; index: number }): number {
  const char = sql[index];
  if (sql.startsWith("--", index)) {
    const end = sql.indexOf("\n", index);
    return end < 0 ? sql.length : end + 1;
  }
  if (sql.startsWith("/*", index)) {
    const end = sql.indexOf("*/", index + 2);
    return end < 0 ? sql.length : end + 2;
  }
  if (char !== "'" && char !== '"' && char !== "`") return index;
  for (let at = index + 1; at < sql.length; at++) {
    if (sql[at] === "\\") at++;
    else if (sql[at] === char && sql[at + 1] === char) at++;
    else if (sql[at] === char) return at + 1;
  }
  return sql.length;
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
 * A value alert's actionParams after an update: nothing when neither half changes, so the column
 * is never rewritten from a stale read; the stored delivery when only the rule changes; else the
 * new delivery, with a graph alert's own rule kept beside the value rule.
 */
export function valueAlertActionParamsUpdate(input: {
  stored: Trigger;
  plan: TriggerMatchPlan | null | undefined;
  matchPlan: TriggerMatchPlan | null | undefined;
  input: { valueAlert?: ValueAlertRule; actionParams?: unknown };
  delivery: Record<string, unknown> | undefined;
}): { actionParams?: Record<string, unknown> } {
  const { stored, plan, delivery } = input;
  const valueRule = readValueAlertRule({
    isValue: plan?.shape === "value",
    action: stored.action,
    stated: input.input.valueAlert,
    stored: stored.actionParams,
  });
  if (delivery === undefined) {
    const isUnchanged = input.matchPlan === undefined && input.input.valueAlert === undefined;
    return isUnchanged ? {} : { actionParams: { ...stored.actionParams, ...valueRule } };
  }
  const graphRule = stored.customGraphId !== null ? findGraphAlertRule(stored) : undefined;
  return { actionParams: { ...graphRule, ...delivery, ...valueRule } };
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
