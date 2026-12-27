/**
 * Which part of a patch lets an online evaluation that is on cost more. Pure.
 * Spec: specs/langy/langy-spending-confirmation.feature
 */
import { paidSettingsChangeWords } from "@langwatch/evaluator-contract";
import {
  mappingsReadMore,
  monitorPaidSettingsOf,
  monitorQueryLevelOf,
  storedMonitorLevel,
  type MonitorExecutionMode,
  type MonitorPatchInput,
  type MonitorSpendingChange,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";

import {
  conditionsChange,
  endRuleChange,
  scheduleChange,
} from "./monitor-spending-frequency.rules.ts";

type Changes = MonitorPatchInput["changes"];
type RunState = Pick<MonitorWithEvaluator, "enabled" | "executionMode">;

/** Whether it judges anything by itself: one that only runs by hand spends nothing while on. */
export function runsByItself({
  enabled,
  executionMode,
}: {
  enabled: boolean;
  executionMode: MonitorExecutionMode;
}): boolean {
  return enabled && executionMode !== "MANUALLY";
}

/** Whether the patch switches it on, or moves one that is on from manual runs to its own. */
export function switchesOn({ monitor, changes }: { monitor: RunState; changes: Changes }): boolean {
  if (!monitor.enabled) return changes.enabled === true;
  return !runsByItself(monitor) && runsByItself(runAfter({ monitor, changes }));
}

/** Whether it judges by itself before the patch and after it, so the patch can raise its cost. */
export function staysRunning({
  monitor,
  changes,
}: {
  monitor: RunState;
  changes: Changes;
}): boolean {
  return runsByItself(monitor) && runsByItself(runAfter({ monitor, changes }));
}

function runAfter({ monitor, changes }: { monitor: RunState; changes: Changes }): RunState {
  return {
    enabled: changes.enabled ?? monitor.enabled,
    executionMode: changes.executionMode ?? monitor.executionMode,
  };
}

/**
 * What the patch raises or replaces, as the card names it. A cap counts as it is enforced, so
 * `caps` are those the runs are really held to, before and after.
 */
export function spendingChangesOf({
  monitor,
  changes,
  caps,
}: {
  monitor: MonitorWithEvaluator;
  changes: Changes;
  caps: Readonly<{ before: number | null; after: number | null }>;
}): MonitorSpendingChange[] {
  return [
    ...capChange(caps),
    ...sampleChange({ monitor, changes }),
    ...judgeChange({ monitor, changes }),
    ...(changesQuery({ monitor, changes }) ? [{ kind: "query" as const }] : []),
    ...conditionsChange({ monitor, changes }),
    ...scheduleChange({ monitor, changes }),
    ...endRuleChange({ monitor, changes }),
    ...traceFieldsChange({ monitor, changes }),
    ...runModeChange({ monitor, changes }),
  ];
}

/** A query that names its own variables decides what the judge reads, and no mapping is read. */
function traceFieldsChange({
  monitor,
  changes: { mappings },
}: {
  monitor: MonitorWithEvaluator;
  changes: Changes;
}): MonitorSpendingChange[] {
  if (mappings === undefined || monitor.matchPlan?.variables.length) return [];
  const readsMore = mappingsReadMore({ before: monitor.mappings, after: mappings });
  return readsMore ? [{ kind: "trace_fields" }] : [];
}

/** A guardrail runs on each call it guards, live traffic on a share, so either can cost more. */
function runModeChange({
  monitor,
  changes: { executionMode },
}: {
  monitor: MonitorWithEvaluator;
  changes: Changes;
}): MonitorSpendingChange[] {
  if (executionMode === undefined || executionMode === monitor.executionMode) return [];
  return [{ kind: "run_mode", to: executionMode }];
}

function capChange({
  before,
  after,
}: {
  before: number | null;
  after: number | null;
}): MonitorSpendingChange[] {
  if (before === null || (after !== null && after <= before)) return [];
  return [{ kind: "daily_cap", fromUsd: before, toUsd: after }];
}

function sampleChange({
  monitor,
  changes,
}: {
  monitor: MonitorWithEvaluator;
  changes: Changes;
}): MonitorSpendingChange[] {
  const { sample = monitor.sample, level = monitor.level } = changes;
  if (sample <= monitor.sample) return [];
  const of = monitorQueryLevelOf(level) === "conversation" ? "conversations" : "traces";
  return [{ kind: "sample", of, from: monitor.sample, to: sample }];
}

/** Another evaluator, or the same one on settings the monitor itself names. */
function judgeChange({
  monitor,
  changes,
}: {
  monitor: MonitorWithEvaluator;
  changes: Changes;
}): MonitorSpendingChange[] {
  const { evaluatorId, evaluatorLabel, checkType, parameters } = changes;
  const isAnother =
    (evaluatorId !== undefined && evaluatorId !== monitor.evaluatorId) ||
    (evaluatorLabel !== undefined && evaluatorLabel !== (monitor.evaluatorLabel ?? null)) ||
    (checkType !== undefined && checkType !== monitor.checkType);
  if (isAnother) return [{ kind: "evaluator" }];
  if (parameters === undefined) return [];

  const from = monitorPaidSettingsOf(monitor);
  const to = monitorPaidSettingsOf({ evaluator: monitor.evaluator, parameters });
  const costsMore = paidSettingsChangeWords({ from, to }).length > 0;
  return costsMore ? [{ kind: "judge", from, to }] : [];
}

/** A level reads other records with the same words, so a new one is a new query. */
function changesQuery({
  monitor,
  changes,
}: {
  monitor: MonitorWithEvaluator;
  changes: Changes;
}): boolean {
  const { query, level } = changes;
  if (query !== undefined && (query?.trim() ?? null) !== (monitor.query?.trim() ?? null)) {
    return true;
  }
  return level !== undefined && storedMonitorLevel(level) !== monitor.level;
}
