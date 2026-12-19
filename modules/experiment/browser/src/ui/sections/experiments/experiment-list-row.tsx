import { useRouter } from "@langwatch/browser-host/use-router";
import { FormattedDate } from "@langwatch/design-system/formatted-date";
import { ListTable } from "@langwatch/design-system/list-table";
import { IconButton, Skeleton, Text, VStack } from "@langwatch/design-system/primitives";
import { useReducedMotion } from "@langwatch/design-system/use-reduced-motion";
import type { ExperimentRun } from "@langwatch/experiment-contract";
import { nowInstant, readableDate } from "@langwatch/time";
import { useEffect, useRef } from "react";
import { ChevronDown, ChevronRight } from "react-feather";

import type { RunSlotQueue } from "../../../behavior/experiments/run-slot-queue.ts";
import { useExperimentListRuns } from "../../../behavior/experiments/use-experiment-list-runs.ts";
import { useMinuteClock } from "../../../behavior/experiments/use-minute-clock.ts";
import { usePrimaryMetricChoice } from "../../../behavior/experiments/use-primary-metric-choice.ts";
import { useRefetchWhenStale } from "../../../behavior/experiments/use-refetch-when-stale.ts";
import { useRefreshWhenStopped } from "../../../behavior/experiments/use-refresh-when-stopped.ts";
import { useWorkbenchDatasets } from "../../../behavior/experiments/use-workbench-datasets.ts";
import { experimentContextChip } from "../../../behavior/langy/langy-context-chips.ts";
import { formatUsd, metricNoun } from "../../../model/experiments/experiment-list-format.ts";
import { listStampOf } from "../../../model/experiments/experiment-list-freshness.ts";
import { metricReason } from "../../../model/experiments/experiment-list-metrics.ts";
import {
  experimentPathOf,
  isEditable,
  opensInWorkbench,
  resultsPathOf,
  workbenchPathOf,
} from "../../../model/experiments/experiment-list-paths.ts";
import { rowViewOf, type RowView } from "../../../model/experiments/experiment-list-row-view.ts";
import {
  datasetNameOf,
  listedSummaryOf,
  experimentTypeLabel,
  lastRunStartedOf,
  shortDay,
  type ExperimentListRow,
} from "../../../model/experiments/experiment-list-row.ts";
import { plural } from "../../../model/experiments/plural.ts";
import { CentredEmpty } from "../../blocks/experiments/centred-empty.tsx";
import {
  ExperimentActionsMenu,
  type ExperimentPermissions,
} from "../../blocks/experiments/experiment-actions-menu.tsx";
import { ExperimentNameCell } from "../../blocks/experiments/experiment-name-cell.tsx";
import { ExperimentResultCell } from "../../blocks/experiments/experiment-result-cell.tsx";
import { ExperimentRunStatus } from "../../blocks/experiments/experiment-run-status.tsx";
import { ExperimentRunsCell } from "../../blocks/experiments/experiment-runs-cell.tsx";
import { ExperimentSelectCheckbox } from "../../blocks/experiments/experiment-select-checkbox.tsx";
import { PrimaryMetricControl } from "../../blocks/experiments/primary-metric-control.tsx";
import { PrimaryMetricLabel } from "../../blocks/experiments/primary-metric-label.tsx";
import { RunSparkline } from "../../blocks/experiments/run-sparkline.tsx";
import { LangyContextTarget } from "../langy/langy-context-target.tsx";
import { ExperimentRowDetails } from "./experiment-row-details.tsx";

/** An opened row lower than this share of the window is scrolled up. */
const OPEN_WITH_ROOM_BELOW = 0.6;

const NO_RUNS: ExperimentRun[] = [];

/** The metric control once the runs name the choices; until then the list's own metric in words. */
function RowMetricControl({
  view,
  onChoose,
}: {
  view: RowView;
  onChoose: (key: string | undefined) => void;
}) {
  const metric = view.fresh ? view.metric : undefined;
  if (metric && view.metrics.length > 0) {
    return (
      <PrimaryMetricControl
        metrics={view.metrics}
        metric={metric}
        defaultKey={view.fallback?.key}
        reason={metricReason({
          metric,
          fallback: view.fallback,
          chosen: view.chosen,
          source: view.fallbackSource,
        })}
        onChoose={onChoose}
      />
    );
  }
  return view.headline ? <PrimaryMetricLabel name={view.headline.metric.label} /> : null;
}

/**
 * Where a row click goes: the results once it has run; a never-run workbench opens to be set up,
 * and a never-run SDK experiment has nothing to open.
 */
function rowHrefOf({
  hasRuns,
  resultsHref,
  projectSlug,
  experiment,
}: {
  hasRuns: boolean;
  resultsHref: string;
  projectSlug: string;
  experiment: ExperimentListRow;
}): string | undefined {
  if (hasRuns) return resultsHref;
  return opensInWorkbench(experiment) ? workbenchPathOf({ projectSlug, experiment }) : undefined;
}

/** The primary metric across the runs as a line, or a centred dash before there are two points. */
function TrendCell({ view, hasRuns }: { view: RowView; hasRuns: boolean }) {
  if (view.sparkline.length < 2 || !view.headline) {
    if (view.state === "loading") return <Skeleton height="12px" width="64px" />;
    return <CentredEmpty label={hasRuns ? "Not enough scored runs" : "No runs yet"} />;
  }
  return (
    <RunSparkline
      values={view.sparkline}
      label={`${metricNoun(view.headline.metric)} across ${plural({ count: view.sparkline.length, noun: "scored run" })}`}
    />
  );
}

function CostCell({ cost, waiting }: { cost: number | undefined; waiting: boolean }) {
  if (cost === undefined && waiting)
    return <Skeleton height="12px" width="40px" marginLeft="auto" />;
  if (cost === undefined) return <CentredEmpty label="No cost" />;
  return (
    <Text textStyle="bodySm" fontVariantNumeric="tabular-nums">
      {formatUsd(cost)}
    </Text>
  );
}

/**
 * One experiment: a summary row whose click opens its results and whose chevron opens it inline.
 * It first draws from the list query, then the row's runs (one call, a few at a time) add the
 * metric choices, history, cost and progress. Opening the row loads the latest run's items.
 */
export function ExperimentListRowSection({
  experiment,
  projectId,
  projectSlug,
  permissions,
  open,
  runSlots,
  selection,
  onToggle,
  onReplicate,
  onDelete,
}: {
  experiment: ExperimentListRow;
  projectId: string;
  projectSlug: string;
  permissions: ExperimentPermissions;
  open: boolean;
  runSlots: RunSlotQueue;
  selection: { checked: boolean; full: boolean; onChange: () => void };
  onToggle: () => void;
  onReplicate: () => void;
  onDelete: () => void;
}) {
  const displayName = experiment.name ?? experiment.slug;
  const runsSummary = listedSummaryOf(experiment);
  const hasRuns = runsSummary.count > 0;
  const toggleRef = useRef<HTMLButtonElement>(null);
  const router = useRouter();
  const runsQuery = useExperimentListRuns({
    projectId,
    experimentId: experiment.id,
    enabled: hasRuns,
    urgent: open,
    slots: runSlots,
  });
  const { chosenKey, choose } = usePrimaryMetricChoice({ projectId, experimentId: experiment.id });
  const fetchedRuns = runsQuery.data?.runs;
  const waiting = hasRuns && !fetchedRuns && !runsQuery.isError;
  const minute = useMinuteClock();
  const view = rowViewOf({
    experiment,
    runs: fetchedRuns ?? NO_RUNS,
    chosenKey,
    loading: runsQuery.isFetching || waiting,
    nowMs: minute,
  });
  useRefreshWhenStopped({ status: view.status, requeue: runsQuery.requeue });
  useRefetchWhenStale({
    active: hasRuns && !!fetchedRuns && !view.fresh,
    stamp: listStampOf(runsSummary),
    requeue: runsQuery.requeue,
  });
  const workbench = useWorkbenchDatasets({
    projectId,
    experimentSlug: experiment.slug,
    enabled: open && experiment.type === "EVALUATIONS_V3" && !experiment.dataset,
  });
  const datasetName = datasetNameOf({ row: experiment, workbench });
  const started = view.lastStartedAt ?? lastRunStartedOf(experiment);
  const startedMs = started === undefined ? undefined : readableDate(started).getTime();
  const reducedMotion = useReducedMotion();
  const resultsHref = resultsPathOf({ projectSlug, experiment });
  const rowHref = rowHrefOf({ hasRuns, resultsHref, projectSlug, experiment });
  const expanded = open && hasRuns;
  // A row opened low on the screen comes up, or its details would open out of sight.
  useEffect(() => {
    const toggle = toggleRef.current;
    if (!expanded || !toggle) return;
    if (toggle.getBoundingClientRect().bottom < window.innerHeight * OPEN_WITH_ROOM_BELOW) return;
    toggle.scrollIntoView({ block: "start", behavior: reducedMotion ? "auto" : "smooth" });
    // only opening moves the page, never a preference that changes while the row is open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded]);
  const close = () => {
    onToggle();
    toggleRef.current?.focus();
  };

  return (
    <>
      <LangyContextTarget
        target={experimentContextChip({ slug: experiment.slug, name: experiment.name })}
      >
        <ListTable.Row
          expanded={expanded}
          onActivate={rowHref ? () => void router.push(rowHref) : undefined}
          data-testid={`experiment-row-${experiment.id}`}
        >
          <ListTable.Cell width="40px" stopRowActivation>
            <ExperimentSelectCheckbox name={displayName} {...selection} />
          </ListTable.Cell>
          <ListTable.Cell width="40px" stopRowActivation>
            {hasRuns && (
              <IconButton
                ref={toggleRef}
                size="xs"
                variant="ghost"
                scrollMarginTop="72px"
                aria-expanded={expanded}
                aria-label={`Details of ${displayName}`}
                onClick={onToggle}
              >
                {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </IconButton>
            )}
          </ListTable.Cell>
          <ListTable.Cell width="25%">
            <ExperimentNameCell
              name={displayName}
              href={experimentPathOf({ projectSlug, experiment })}
              datasetName={datasetName}
              datasetHref={
                experiment.dataset ? `/${projectSlug}/datasets/${experiment.dataset.id}` : undefined
              }
            />
          </ListTable.Cell>
          <ListTable.Cell width="23%">
            <ExperimentResultCell
              headline={view.headline}
              control={<RowMetricControl view={view} onChoose={choose} />}
              change={view.change}
              targets={view.targets}
              state={view.state}
              changePending={waiting && runsSummary.count > 1 && view.status !== "running"}
            />
          </ListTable.Cell>
          <ListTable.Cell width="96px">
            <TrendCell view={view} hasRuns={hasRuns} />
          </ListTable.Cell>
          <ListTable.Cell width="9%">
            <ExperimentRunsCell runs={view.runCount} targets={view.targetCount} />
          </ListTable.Cell>
          <ListTable.Cell width="8%" numeric>
            <CostCell cost={view.cost} waiting={view.state === "loading"} />
          </ListTable.Cell>
          <ListTable.Cell width="11%">
            <ExperimentRunStatus status={view.status} progress={view.progress} />
          </ListTable.Cell>
          <ListTable.Cell width="11%" nowrap>
            {startedMs === undefined ? (
              <CentredEmpty label="Never run" />
            ) : (
              <VStack align="start" gap={0}>
                <FormattedDate value={startedMs}>
                  {shortDay({ epochMs: startedMs, nowMs: nowInstant().epochMilliseconds })}
                </FormattedDate>
                <Text textStyle="caption" color="fg.muted" title="How it ran">
                  {experimentTypeLabel(experiment)}
                </Text>
              </VStack>
            )}
          </ListTable.Cell>
          <ListTable.ActionCell>
            <ExperimentActionsMenu
              experiment={experiment}
              projectSlug={projectSlug}
              permissions={permissions}
              onReplicate={onReplicate}
              onDelete={onDelete}
            />
          </ListTable.ActionCell>
        </ListTable.Row>
      </LangyContextTarget>
      {expanded && (
        <ExperimentRowDetails
          experimentId={experiment.id}
          displayName={displayName}
          datasetName={datasetName}
          projectId={projectId}
          runsQuery={runsQuery}
          runs={view.runs}
          running={view.status === "running"}
          fresh={view.fresh}
          metric={view.metric}
          resultsHref={resultsHref}
          editHref={
            permissions.canEdit && isEditable(experiment)
              ? workbenchPathOf({ projectSlug, experiment })
              : undefined
          }
          onClose={close}
        />
      )}
    </>
  );
}
