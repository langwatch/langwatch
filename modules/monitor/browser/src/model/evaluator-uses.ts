/**
 * Where a saved evaluator runs, as its page reads it: the online evaluations and guardrails that
 * use it, the version each one runs, and the queries among them Test it can read. Pure.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import { AGENT_JUDGE_MAX_STEPS } from "@langwatch/evaluator-contract";
import { partsFromPlan } from "@langwatch/monitor-contract/draft";

import {
  editReadingOf,
  type EditOrigin,
  type SavedMonitor,
  versionRunsPiiOf,
} from "./online-evaluation-edit.ts";

/** One online evaluation or guardrail that runs the evaluator. */
export type EvaluatorUse = Readonly<{
  id: string;
  name: string;
  isGuardrail: boolean;
  /** The label it follows; undefined follows the latest version. */
  label: string | undefined;
  /** The version it runs today; null while the versions are not known. */
  version: number | null;
  /** The variables its query selects; undefined where no query gives them. */
  queryVariables: readonly string[] | undefined;
  /** Whether it judges every match and nothing stops its spend. */
  isUncapped: boolean;
}>;

/** A label that points at a version. */
export type AssignedLabel = Readonly<{ label: string; version: number }>;

function selectedVariablesOf(monitor: SavedMonitor): readonly string[] | undefined {
  if (monitor.executionMode !== "ON_MESSAGE" || !monitor.query || !monitor.matchPlan) return;
  const names = partsFromPlan(monitor.matchPlan).variables.map(({ name }) => name);
  return names.length > 0 ? names : undefined;
}

export function evaluatorUsesOf({
  monitors,
  evaluatorId,
  labels,
  latest,
}: {
  monitors: readonly SavedMonitor[];
  evaluatorId: string;
  labels: readonly AssignedLabel[];
  latest: number | null;
}): EvaluatorUse[] {
  return monitors
    .filter((monitor) => monitor.evaluatorId === evaluatorId)
    .map((monitor) => {
      const label = monitor.evaluatorLabel ?? undefined;
      // A label that points at no version runs the latest one.
      const pinned = labels.find((assigned) => assigned.label === label)?.version;
      return {
        id: monitor.id,
        name: monitor.name,
        isGuardrail: monitor.executionMode === "AS_GUARDRAIL",
        label,
        version: pinned ?? latest,
        queryVariables: selectedVariablesOf(monitor),
        isUncapped: monitor.sample === 1 && !monitor.dailyCapUsd,
      };
    });
}

/**
 * The evaluator's online evaluations whose query Test it can read: one this editor can write back,
 * selecting at least one variable. A guardrail has no query.
 */
export function sharedQueriesOf({
  monitors,
  evaluatorId,
}: {
  monitors: readonly SavedMonitor[];
  evaluatorId: string | undefined;
}): EditOrigin[] {
  return monitors.flatMap((monitor) => {
    if (evaluatorId === undefined || monitor.evaluatorId !== evaluatorId) return [];
    if (selectedVariablesOf(monitor) === undefined) return [];
    const reading = editReadingOf(monitor);
    return reading.kind === "editable" ? [reading.edit.origin] : [];
  });
}

/** What an agent judge as the new version means for a use that gets it, or undefined. */
export function agentJudgeWordsOf({
  isGuardrail,
  isUncapped,
}: Pick<EvaluatorUse, "isGuardrail" | "isUncapped">): string | undefined {
  if (isGuardrail)
    return "An agent judge cannot check live requests, so this guardrail stops working";
  if (!isUncapped) return undefined;
  return (
    "It judges every match with no daily cap, and an agent judge makes up to " +
    `${AGENT_JUDGE_MAX_STEPS} model calls a match`
  );
}

/** What a new version means for one use: the version it will run, and what its query misses. */
export type UseAfterSave = EvaluatorUse &
  Readonly<{
    /** Whether it runs the new version once the picked labels are moved. */
    getsNewVersion: boolean;
    isQueryChanged: boolean;
    missing: readonly string[];
  }>;

export function usesAfterSaveOf({
  uses,
  movedLabels,
  assigned,
  variables,
  edited,
}: {
  uses: readonly EvaluatorUse[];
  movedLabels: readonly string[];
  assigned: readonly AssignedLabel[];
  /** What the changed evaluator reads. */
  variables: readonly string[];
  /** The queries this save changes too: the variables each one selects now, by evaluation. */
  edited: Readonly<Record<string, readonly string[]>>;
}): UseAfterSave[] {
  return uses.map((use) => {
    const isPinned = assigned.some(({ label }) => label === use.label);
    const isMoved = use.label !== undefined && movedLabels.includes(use.label);
    const selected = edited[use.id] ?? use.queryVariables;
    return {
      ...use,
      getsNewVersion: !isPinned || isMoved,
      isQueryChanged: edited[use.id] !== undefined,
      missing: selected ? variables.filter((name) => !selected.includes(name)) : [],
    };
  });
}

/**
 * The evaluations and guardrails that are on and start PII detection once this save gives them its
 * new version: the ones that do not run it today. A label at another version keeps its own.
 */
export function startsPiiIn({
  monitors,
  evaluatorId,
  isPii,
  wasPii,
  movedLabels,
  versions,
  labels,
}: {
  monitors: readonly Pick<SavedMonitor, "id" | "evaluatorId" | "evaluatorLabel" | "enabled">[];
  evaluatorId: string;
  /** Whether the judge being saved detects PII. */
  isPii: boolean;
  /** Whether the saved one does, for versions that could not be read. */
  wasPii: boolean;
  movedLabels: readonly string[];
  versions: Parameters<typeof versionRunsPiiOf>[0]["versions"];
  labels: readonly AssignedLabel[];
}): string[] {
  if (!isPii) return [];
  return monitors.flatMap((monitor) => {
    if (monitor.evaluatorId !== evaluatorId || !monitor.enabled) return [];
    const label = monitor.evaluatorLabel ?? undefined;
    const isPinned = labels.some((assigned) => assigned.label === label);
    if (isPinned && !(label !== undefined && movedLabels.includes(label))) return [];
    const runs = versionRunsPiiOf({ label, replacesLatest: false, versions, labels });
    return (runs ?? wasPii) ? [] : [monitor.id];
  });
}
