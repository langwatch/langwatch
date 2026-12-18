import type { ExperimentRun } from "@langwatch/experiment-contract";

import { describeChange, type ChangeInWords } from "./experiment-list-format.ts";
import { runsAreFresh } from "./experiment-list-freshness.ts";
import {
  cellProgressOf,
  defaultMetric,
  defaultSourceOf,
  type DefaultSource,
  hasEndedRun,
  headlineOf,
  leadMetric,
  metricsOfRuns,
  runCost,
  runsOldestFirst,
  sparklineOf,
  summariseResult,
  type CellProgress,
  type ListMetric,
  type ResultHeadline,
} from "./experiment-list-metrics.ts";
import { opensInWorkbench } from "./experiment-list-paths.ts";
import { listedSummaryOf, type ExperimentListRow } from "./experiment-list-row.ts";
import { runStatusOf, targetCountOfRun, type RunStatus } from "./experiment-list-run-status.ts";

/** What a result cell says when it has no headline. */
export type ResultState =
  | "loading"
  | "no-runs"
  | "waiting"
  | "no-evaluators"
  | "no-numeric"
  | "no-result";

/** Everything a closed row shows, worked out from the list row and the runs that came for it. */
export type RowView = {
  /** Oldest first. */
  runs: ExperimentRun[];
  /** Whether the runs are the ones the list describes. */
  fresh: boolean;
  /** The runs' own count once they are fresh (newer than the list is), else the list's. */
  runCount: number;
  /** When the newest fresh run started; undefined until then. */
  lastStartedAt: number | undefined;
  metrics: ListMetric[];
  /** The metric the row leads with: the person's pick, else the default. */
  metric: ListMetric | undefined;
  /** What the row leads with without a pick. */
  fallback: ListMetric | undefined;
  /** The step of the default rule that picked the fallback. */
  fallbackSource: DefaultSource;
  chosen: boolean;
  headline: ResultHeadline | undefined;
  change: ChangeInWords | undefined;
  sparkline: number[];
  /** Targets of a workbench experiment, when there is more than one. */
  targets: number | undefined;
  targetCount: number | undefined;
  cost: number | undefined;
  status: RunStatus;
  progress: CellProgress | undefined;
  state: ResultState;
};

function changeOf({ runs, metric }: { runs: ExperimentRun[]; metric: ListMetric | undefined }) {
  const change = metric ? summariseResult({ runs, metric })?.change : undefined;
  if (!metric || !change) return undefined;
  return describeChange({
    delta: change.delta,
    kind: metric.kind,
    against: change.againstRunNumber,
  });
}

function stateOf({
  hasRuns,
  loading,
  fresh,
  metrics,
  reported,
  live,
}: {
  hasRuns: boolean;
  loading: boolean;
  fresh: boolean;
  /** The latest run has not ended. */
  live: boolean;
  /** Evaluators with a number. */
  metrics: number;
  /** Evaluators that reported anything, numbers or not. */
  reported: boolean;
}): ResultState {
  if (!hasRuns) return "no-runs";
  if (loading && !fresh) return "loading";
  if (!fresh || metrics > 0) return "no-result";
  if (reported) return "no-numeric";
  return live ? "waiting" : "no-evaluators";
}

/**
 * A closed row's view. Cached runs count only while they match the list, so one headline serves a
 * closed and an open row; until then the list's own summary draws the row.
 */
export function rowViewOf({
  experiment,
  runs: fetched,
  chosenKey,
  loading,
  nowMs,
}: {
  experiment: ExperimentListRow;
  runs: ExperimentRun[];
  chosenKey: string | undefined;
  /** The row's runs are on their way: waiting for a slot or in flight. */
  loading: boolean;
  nowMs: number;
}): RowView {
  const runs = runsOldestFirst(fetched);
  const runsSummary = listedSummaryOf(experiment);
  const listPrimary = runsSummary.primaryMetric;
  const fresh = runsAreFresh({ runs, runsSummary });
  const metrics = metricsOfRuns(runs);
  const latestEnded = runs.filter(hasEndedRun).at(-1);
  const preferred = latestEnded ? metricsOfRuns([latestEnded]) : undefined;
  const metric = leadMetric({ metrics, chosenKey, listPrimary, preferred });
  const known = fresh ? runs : [];
  const shown = fresh ? metric : undefined;
  const latest = known.at(-1);
  const workbench = opensInWorkbench(experiment);
  const targetCount = targetCountOfRun({ run: latest });
  // Fresh runs are never older than the list, so their timestamps tell a live run from a
  // cut-off one.
  const status = runStatusOf({
    runsSummary: latest
      ? { ...runsSummary, latestRun: { timestamps: latest.timestamps } }
      : runsSummary,
    nowMs,
  });
  return {
    runs,
    fresh,
    runCount: fresh ? runs.length : runsSummary.count,
    lastStartedAt: latest?.timestamps.createdAt,
    metrics,
    metric,
    fallback: defaultMetric({ metrics, listPrimary, preferred }),
    fallbackSource: defaultSourceOf({ metrics, listPrimary }),
    chosen: !!metric && metric.key === chosenKey,
    headline: headlineOf({ runs: known, metric: shown, listPrimary }),
    change: status === "running" ? undefined : changeOf({ runs: known, metric: shown }),
    sparkline: shown ? sparklineOf({ runs: known, metric: shown }) : [],
    targets: targetCount && targetCount > 1 ? targetCount : undefined,
    targetCount,
    cost: latest ? runCost(latest) : undefined,
    status,
    // A running count would stand still until the run ends: only a stopped run says how far it got.
    progress: status === "stopped" ? cellProgressOf({ run: latest, workbench }) : undefined,
    state: stateOf({
      hasRuns: runsSummary.count > 0,
      loading,
      fresh,
      metrics: metrics.length,
      reported: runs.some((run) => Object.keys(run.summary.evaluations).length > 0),
      // An unfinished run left alone reads Stopped: it waits for nothing.
      live: status === "running",
    }),
  };
}
