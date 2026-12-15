import { EmptyValue } from "@langwatch/design-system/empty-value";
import { FormattedDate } from "@langwatch/design-system/formatted-date";
import { ListTable } from "@langwatch/design-system/list-table";
import { IconButton, Skeleton, Table, Text } from "@langwatch/design-system/primitives";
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
import { formatUsd } from "../../../model/experiments/experiment-list-format.ts";
import { listStampOf } from "../../../model/experiments/experiment-list-freshness.ts";
import { metricReason } from "../../../model/experiments/experiment-list-metrics.ts";
import {
  experimentPathOf,
  isEditable,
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
import { LangyContextTarget } from "../langy/langy-context-target.tsx";
import { ExperimentRowDetails } from "./experiment-row-details.tsx";

/** Even, compact rows: a little tighter than the list table's default. */
const CELL = { paddingY: 3 } as const;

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

function CostCell({ cost, waiting }: { cost: number | undefined; waiting: boolean }) {
  if (cost === undefined && waiting)
    return <Skeleton height="12px" width="40px" marginLeft="auto" />;
  return (
    <Text
      textStyle="bodySm"
      color={cost === undefined ? "fg.muted" : "fg"}
      fontVariantNumeric="tabular-nums"
    >
      {formatUsd(cost)}
    </Text>
  );
}

/**
 * One experiment: a summary row that opens inline. It first draws from the list query, then the
 * row's runs (one call, a few at a time) add the metric choices, history, cost and progress.
 * Opening the row loads the latest run's items for the targets.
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
  // A row opened low on the screen comes up, or its details would open out of sight.
  useEffect(() => {
    const toggle = toggleRef.current;
    if (!open || !toggle) return;
    if (toggle.getBoundingClientRect().bottom < window.innerHeight * OPEN_WITH_ROOM_BELOW) return;
    toggle.scrollIntoView({ block: "start", behavior: reducedMotion ? "auto" : "smooth" });
    // only opening moves the page, never a preference that changes while the row is open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const close = () => {
    onToggle();
    toggleRef.current?.focus();
  };

  return (
    <>
      <LangyContextTarget
        target={experimentContextChip({ slug: experiment.slug, name: experiment.name })}
      >
        <Table.Row
          cursor="pointer"
          data-testid={`experiment-row-${experiment.id}`}
          onClick={onToggle}
        >
          <Table.Cell width="40px" {...CELL}>
            <ExperimentSelectCheckbox name={displayName} {...selection} />
          </Table.Cell>
          <Table.Cell width="48px" {...CELL}>
            <IconButton
              ref={toggleRef}
              size="xs"
              variant="ghost"
              scrollMarginTop="72px"
              aria-expanded={open}
              aria-label={`Details of ${displayName}`}
              onClick={(e) => {
                e.stopPropagation();
                onToggle();
              }}
            >
              {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </IconButton>
          </Table.Cell>
          <Table.Cell width="25%" {...CELL}>
            <ExperimentNameCell
              name={displayName}
              href={experimentPathOf({ projectSlug, experiment })}
              kind={experimentTypeLabel(experiment)}
              datasetName={datasetName}
              datasetHref={
                experiment.dataset ? `/${projectSlug}/datasets/${experiment.dataset.id}` : undefined
              }
            />
          </Table.Cell>
          <Table.Cell width="29%" {...CELL}>
            <ExperimentResultCell
              headline={view.headline}
              control={<RowMetricControl view={view} onChoose={choose} />}
              change={view.change}
              targets={view.targets}
              sparkline={view.sparkline}
              state={view.state}
              changePending={waiting && runsSummary.count > 1 && view.status !== "running"}
            />
          </Table.Cell>
          <Table.Cell width="10%" {...CELL}>
            <ExperimentRunsCell runs={view.runCount} targets={view.targetCount} />
          </Table.Cell>
          <Table.Cell width="9%" textAlign="end" {...CELL}>
            <CostCell cost={view.cost} waiting={view.state === "loading"} />
          </Table.Cell>
          <Table.Cell width="12%" {...CELL}>
            <ExperimentRunStatus status={view.status} progress={view.progress} />
          </Table.Cell>
          <Table.Cell width="10%" whiteSpace="nowrap" {...CELL}>
            {startedMs === undefined ? (
              <EmptyValue label="Never run" />
            ) : (
              <FormattedDate value={startedMs}>
                {shortDay({ epochMs: startedMs, nowMs: nowInstant().epochMilliseconds })}
              </FormattedDate>
            )}
          </Table.Cell>
          <ListTable.ActionCell>
            <ExperimentActionsMenu
              experiment={experiment}
              projectSlug={projectSlug}
              permissions={permissions}
              onReplicate={onReplicate}
              onDelete={onDelete}
            />
          </ListTable.ActionCell>
        </Table.Row>
      </LangyContextTarget>
      {open && (
        <ExperimentRowDetails
          experimentId={experiment.id}
          displayName={displayName}
          datasetName={datasetName}
          projectId={projectId}
          hasRuns={hasRuns}
          runsQuery={runsQuery}
          runs={view.runs}
          fresh={view.fresh}
          metric={view.metric}
          resultsHref={resultsPathOf({ projectSlug, experiment })}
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
