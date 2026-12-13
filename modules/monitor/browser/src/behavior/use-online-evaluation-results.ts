/**
 * The online evaluations list's seven-day summaries and one evaluation's Results tab, read from
 * the evaluation module while the editor flag is on (ADR-245).
 */

import { isLegacyOnlineEvaluationWorkbenchState } from "@langwatch/experiment-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { nowEpochMs } from "@langwatch/time";
import { useState } from "react";

import {
  DEFAULT_RESULT_WINDOW,
  windowBoundsOf,
  type OnlineEvaluationSummaryRow,
  type ResultWindowValue,
} from "../model/online-evaluation-results-words.ts";
import { monitorApi } from "./monitor-api.ts";

/** The monitor fields a row reads, as the list query hands them over the wire. */
type ListedMonitor = Pick<
  MonitorWithEvaluator,
  | "id"
  | "name"
  | "checkType"
  | "level"
  | "enabled"
  | "autoPausedReason"
  | "executionMode"
  | "createdBy"
> & { evaluator: OnlineEvaluationSummaryRow["evaluator"] };

/** Every evaluation's row with its last seven days; nothing is read while `enabled` is false. */
export function useOnlineEvaluationSummaries({
  projectId,
  timeZone,
  enabled,
  monitors,
}: {
  projectId: string | undefined;
  timeZone: string;
  enabled: boolean;
  monitors: readonly ListedMonitor[] | undefined;
}) {
  const summaries = monitorApi.evaluations.listOnlineEvaluationSummaries.useQuery(
    { projectId: projectId ?? "", timeZone },
    { enabled: !!projectId && enabled },
  );
  const byMonitor = new Map(
    (summaries.data?.evaluations ?? []).map((summary) => [summary.monitorId, summary] as const),
  );
  const rows: OnlineEvaluationSummaryRow[] = (monitors ?? []).map((monitor) => ({
    id: monitor.id,
    name: monitor.name,
    checkType: monitor.checkType,
    level: monitor.level,
    enabled: monitor.enabled,
    autoPausedReason: monitor.enabled ? null : (monitor.autoPausedReason ?? null),
    executionMode: monitor.executionMode,
    createdByName: monitor.createdBy?.name ?? null,
    evaluator: monitor.evaluator,
    summary: byMonitor.get(monitor.id),
  }));
  return { summaries, rows };
}

/** Why the Results tab cannot show: the editor is off, or the evaluation is not the project's. */
export type ResultsRefusal = "not_enabled" | "not_found";

/** The wire message of a handled error is its code (#5984), so the code is read from it. */
export function refusalOf(error: unknown): ResultsRefusal | null {
  const message =
    error !== null && typeof error === "object" && "message" in error ? error.message : null;
  if (message === "online_evaluations_editor_not_enabled") return "not_enabled";
  if (message === "monitor_not_found") return "not_found";
  return null;
}

/** One evaluation and its results over the window the viewer picked, seven days to start. */
export function useOnlineEvaluationResults({
  projectId,
  monitorId,
  timeZone,
  enabled,
  now = nowEpochMs,
}: {
  projectId: string | undefined;
  monitorId: string | undefined;
  timeZone: string;
  enabled: boolean;
  now?: () => number;
}) {
  const [window, setWindow] = useState<ResultWindowValue>(DEFAULT_RESULT_WINDOW);
  // The bounds are fixed when the window is picked, so a re-render never asks for a new key.
  const [bounds, setBounds] = useState(() =>
    windowBoundsOf({ window: DEFAULT_RESULT_WINDOW, now: now() }),
  );

  const monitor = monitorApi.monitors.getById.useQuery(
    { projectId: projectId ?? "", id: monitorId ?? "" },
    { enabled: !!projectId && !!monitorId },
  );

  const results = monitorApi.evaluations.getOnlineEvaluationResults.useQuery(
    {
      projectId: projectId ?? "",
      monitorId: monitorId ?? "",
      start: bounds.start,
      end: bounds.end,
      timeZone,
    },
    { enabled: !!projectId && !!monitorId && enabled },
  );

  const pickWindow = (next: ResultWindowValue) => {
    setWindow(next);
    setBounds(windowBoundsOf({ window: next, now: now() }));
  };

  return { monitor, results, window, pickWindow };
}

/** Where an evaluation is edited: the drawer, its legacy workbench, or not known yet. */
export type EditTarget =
  | { kind: "drawer" }
  | { kind: "workbench"; slug: string }
  | { kind: "pending" }
  | { kind: "failed"; error: unknown; retry: () => void }
  | { kind: "no_access" };

/**
 * A legacy experiment-backed evaluation is edited in its workbench. Edit waits for the lookup and
 * stays off when it failed; without experiment access it cannot be edited here at all.
 */
export function useEditTarget({
  projectId,
  experimentId,
  canViewExperiments,
}: {
  projectId: string | undefined;
  experimentId: string | null | undefined;
  canViewExperiments: boolean;
}): EditTarget {
  const lookup = !!projectId && !!experimentId && canViewExperiments;
  const experiments = monitorApi.experiments.getAllByProjectId.useQuery(
    { projectId: projectId ?? "" },
    { enabled: lookup },
  );
  if (projectId && experimentId && !canViewExperiments) return { kind: "no_access" };
  if (!lookup) return { kind: "drawer" };
  if (experiments.data === undefined) {
    return experiments.isError
      ? { kind: "failed", error: experiments.error, retry: () => void experiments.refetch() }
      : { kind: "pending" };
  }
  const experiment = experiments.data.find((one) => one.id === experimentId);
  return experiment && isLegacyOnlineEvaluationWorkbenchState(experiment.workbenchState)
    ? { kind: "workbench", slug: experiment.slug }
    : { kind: "drawer" };
}
