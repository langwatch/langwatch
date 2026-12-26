/**
 * The conditions an online evaluation kept from its earlier setup, as the editor's Only when block
 * reads and edits them: labels from the precondition vocabulary, the rules each field offers, and
 * what stops them from saving. A new evaluation has none and never gets any here. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-what-to-evaluate.feature
 */
import {
  findPreconditionRunProblems,
  PRECONDITION_FIELD_RULES,
  PRECONDITION_OFFERED_FIELDS,
  PRECONDITION_RULES,
  type PreconditionField,
  type PreconditionRule,
} from "@langwatch/analytics-contract";
import { availableFilters, type FilterField } from "@langwatch/analytics-filters";
import { QUERY_ONLY_PRECONDITION } from "@langwatch/monitor-contract";

import type { EditOrigin } from "./online-evaluation-edit.ts";

/** One kept condition as the block edits it; key and subkey only when the field reads them. */
export type KeptCondition = Readonly<{
  field: string;
  rule: string;
  value: string;
  key?: string;
  subkey?: string;
}>;

/** What the block holds: a list, or the stored `{}` of older rows, kept as is until removed. */
export type KeptConditions =
  | Readonly<{ kind: "list"; conditions: readonly KeptCondition[] }>
  | Readonly<{ kind: "stored"; value: Record<string, unknown> }>;

const NO_CONDITIONS: KeptConditions = { kind: "list", conditions: [] };

/** The conditions an edit starts with; a new evaluation starts, and saves, with none. */
export function keptConditionsOf(origin: EditOrigin | undefined): KeptConditions {
  const stored = origin?.preconditions;
  if (stored === undefined) return NO_CONDITIONS;
  if (Array.isArray(stored)) return { kind: "list", conditions: stored };
  return { kind: "stored", value: stored };
}

/** What a save writes back: the list as edited, or the stored value untouched. */
export function sentConditionsOf(kept: KeptConditions): KeptCondition[] | Record<string, unknown> {
  return kept.kind === "list" ? [...kept.conditions] : kept.value;
}

/**
 * Whether what the query matches answers to the conditions: `not_yet` for an evaluation that had
 * its own query before the upgrade, until a save; never at `batch`, which judges all it matched.
 */
export type ConditionsApply = "applied" | "not_yet" | "batch";

export function conditionsApplyOf({
  origin,
  isBatch,
}: {
  origin: EditOrigin | undefined;
  isBatch: boolean;
}): ConditionsApply {
  if (isBatch) return "batch";
  return origin?.monitor.preconditionsAfterQuery === true ? "applied" : "not_yet";
}

/**
 * Whether no run can read what is stored, so nothing is judged once the conditions apply: a value
 * that is no list, or a list with an element no run can apply.
 */
export function areConditionsUnreadable(origin: EditOrigin): boolean {
  const stored: unknown = origin.monitor.preconditions;
  if (stored === null || stored === undefined) return false;
  return !Array.isArray(stored) || findPreconditionRunProblems(stored).length > 0;
}

/** A kept condition the check of a live run can read. */
export type CheckedCondition = KeptCondition &
  Readonly<{ field: PreconditionField; rule: PreconditionRule }>;

function isCheckable(condition: KeptCondition): condition is CheckedCondition {
  return (
    isPreconditionField(condition.field) &&
    isPreconditionRule(condition.rule) &&
    !isIncompleteCondition(condition)
  );
}

/**
 * The conditions a preview, a test, a backtest and the estimate check, as the saved evaluation
 * will: none at batch, which judges all it matched. One still being written is left out. What no
 * run can read, such as a stored `{}`, is sent as the condition no trace meets.
 */
export function checkedConditionsOf({
  kept,
  isBatch,
  isUnreadable = kept.kind === "stored",
}: {
  kept: KeptConditions;
  isBatch: boolean;
  isUnreadable?: boolean;
}): CheckedCondition[] | undefined {
  if (isBatch) return undefined;
  if (isUnreadable) return [{ ...QUERY_ONLY_PRECONDITION }];
  const checked = kept.kind === "list" ? kept.conditions.filter(isCheckable) : [];
  return checked.length === 0 ? undefined : checked;
}

/** Whether the editor shows the Only when block: only while a kept condition is left. */
export function hasKeptConditions(kept: KeptConditions): boolean {
  return kept.kind === "stored" || kept.conditions.length > 0;
}

const RULE_LABELS: Readonly<Record<PreconditionRule, string>> = {
  is: "is",
  contains: "contains",
  not_contains: "does not contain",
  matches_regex: "matches regex",
};

const EXTRA_FIELD_LABELS: Readonly<Partial<Record<string, string>>> = {
  input: "Input",
  output: "Output",
};

function filterOf(field: string) {
  return Object.hasOwn(availableFilters, field)
    ? availableFilters[field as FilterField]
    : undefined;
}

function isPreconditionField(field: string): field is PreconditionField {
  return Object.hasOwn(PRECONDITION_FIELD_RULES, field);
}

function isPreconditionRule(rule: string): rule is PreconditionRule {
  return (PRECONDITION_RULES as readonly string[]).includes(rule);
}

/** A field's name in the filter registry, or the stored field itself when it has none. */
export function conditionFieldLabel(field: string): string {
  return EXTRA_FIELD_LABELS[field] ?? filterOf(field)?.name ?? field;
}

export function conditionRuleLabel(rule: string): string {
  return isPreconditionRule(rule) ? RULE_LABELS[rule] : rule;
}

/** The fields offered, with the condition's own first when the vocabulary no longer offers it. */
export function conditionFieldOptions(current: string): { value: string; label: string }[] {
  const offered: readonly string[] = PRECONDITION_OFFERED_FIELDS;
  const fields = offered.includes(current) ? offered : [current, ...offered];
  return fields.map((field) => ({ value: field, label: conditionFieldLabel(field) }));
}

/** The rules a field offers, with the condition's own kept when the field does not offer it. */
export function conditionRuleOptions({
  field,
  current,
}: {
  field: string;
  current: string;
}): { value: string; label: string }[] {
  const allowed: readonly string[] = isPreconditionField(field)
    ? PRECONDITION_FIELD_RULES[field]
    : PRECONDITION_RULES;
  const rules = allowed.includes(current) || current === "" ? allowed : [current, ...allowed];
  return rules.map((rule) => ({ value: rule, label: conditionRuleLabel(rule) }));
}

/** The label of the key a field reads, such as the metadata key; undefined when it reads none. */
export function conditionKeyLabel(field: string): string | undefined {
  const keyFilter = filterOf(field)?.requiresKey?.filter;
  return keyFilter ? (filterOf(keyFilter)?.name ?? keyFilter) : undefined;
}

/** The condition as one line where it is only read, such as: Metadata channel is "web". */
export function conditionWordsOf({ field, rule, value, key, subkey }: KeptCondition): string {
  return [conditionFieldLabel(field), key, subkey, conditionRuleLabel(rule), `"${value}"`]
    .filter((part) => part !== undefined && part !== "")
    .join(" ");
}

/** The condition moved to another field: a rule that field offers, and no key it does not read. */
export function withConditionField({
  condition,
  field,
}: {
  condition: KeptCondition;
  field: string;
}): KeptCondition {
  const rules = conditionRuleOptions({ field, current: "" }).map((option) => option.value);
  const rule = rules.includes(condition.rule) ? condition.rule : (rules[0] ?? condition.rule);
  const { key: _key, subkey: _subkey, ...rest } = condition;
  return conditionKeyLabel(field) === undefined
    ? { ...rest, field, rule }
    : { ...condition, field, rule };
}

/** Whether a kept condition reads a field the API no longer accepts, so it must go to save. */
export function isRetiredConditionField(field: string): boolean {
  return !(PRECONDITION_OFFERED_FIELDS as readonly string[]).includes(field);
}

/** The runtime reads the value and the key as written, so a single space is either. */
function isIncompleteCondition({ field, value, key }: KeptCondition): boolean {
  return value === "" || (conditionKeyLabel(field) !== undefined && !key);
}

/**
 * What stops the kept conditions from saving: a field no longer offered, named, or a value or a
 * key the field reads left empty.
 */
export function keptConditionsIssueOf(kept: KeptConditions): string | undefined {
  if (kept.kind !== "list") return undefined;
  const retired = [
    ...new Set(
      kept.conditions
        .filter((condition) => isRetiredConditionField(condition.field))
        .map((condition) => conditionFieldLabel(condition.field)),
    ),
  ];
  if (retired.length > 0) {
    const fields = retired.join(", ");
    const those = retired.length > 1 ? "those conditions" : "that condition";
    return `${fields} can no longer be used under Only when. Remove ${those} to save.`;
  }
  const isIncomplete = kept.conditions.some(isIncompleteCondition);
  return isIncomplete ? "Fill in every condition under Only when, or remove it." : undefined;
}
