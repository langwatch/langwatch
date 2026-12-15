import { Link } from "@langwatch/browser-host/link";
import { Banner, BannerAction } from "@langwatch/design-system/banner";
import { ListTable } from "@langwatch/design-system/list-table";
import { Button, Box, Flex, Text } from "@langwatch/design-system/primitives";
import { SkeletonRows } from "@langwatch/design-system/skeletons";
import type { ExperimentRun } from "@langwatch/experiment-contract";
import { explainAnyError } from "@langwatch/handled-error/presentation";
import { ChevronUp, Eye, Pencil } from "lucide-react";

import { useExperimentRunItems } from "../../../behavior/experiments/use-experiment-run-items.ts";
import { useRefetchWhenStale } from "../../../behavior/experiments/use-refetch-when-stale.ts";
import {
  noMetricNote,
  runCost,
  type ListMetric,
} from "../../../model/experiments/experiment-list-metrics.ts";
import { costsExceedRun } from "../../../model/experiments/experiment-list-target-notes.ts";
import {
  targetResultsOf,
  type TargetResult,
} from "../../../model/experiments/experiment-list-targets.ts";
import { testedOnOf } from "../../../model/experiments/experiment-list-tested-on.ts";
import { ExperimentRunsTable } from "../../blocks/experiments/experiment-runs-table.tsx";
import { ExperimentTargetsTable } from "../../blocks/experiments/experiment-targets-table.tsx";
import { ExperimentTestedOn } from "../../blocks/experiments/experiment-tested-on.tsx";

export const LIST_COLUMN_COUNT = 9;

/** The list's own box (a size container, see the page) less its two 1px borders. */
const PANEL_WIDTH = "calc(100cqw - 2px)";

const NO_TARGETS: TargetResult[] = [];

type RunsQueryState = {
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  data: unknown;
  refetch: () => unknown;
  /** A runs call is on the wire or waiting for a slot. */
  busy: boolean;
  requeue: () => unknown;
};

function LoadErrorBanner({
  error,
  title,
  onRetry,
}: {
  error: unknown;
  title: string;
  onRetry: () => void;
}) {
  return (
    <Banner
      status="error"
      placement="inline"
      title={title}
      action={<BannerAction onClick={onRetry}>Try again</BannerAction>}
    >
      {explainAnyError(error).description}
    </Banner>
  );
}

function costNoteOf({ ended, reused }: { ended: boolean; reused: boolean }): string | undefined {
  if (!ended) return "Cost per target is shown once the run ends";
  return reused ? "This run reused earlier results, so cost per target is not known" : undefined;
}

/**
 * What an opened row shows, on one left edge: what the latest run was tested on, every target of
 * that run, and the run history. The metric it reads is the one the row leads with.
 */
export function ExperimentRowDetails({
  experimentId,
  displayName,
  datasetName,
  projectId,
  hasRuns,
  runsQuery,
  runs,
  fresh,
  metric,
  resultsHref,
  editHref,
  onClose,
}: {
  experimentId: string;
  displayName: string;
  datasetName: string | undefined;
  projectId: string;
  hasRuns: boolean;
  runsQuery: RunsQueryState;
  /** Oldest first. */
  runs: ExperimentRun[];
  /** The runs are the ones the list describes; items are asked for only then. */
  fresh: boolean;
  metric: ListMetric | undefined;
  resultsHref: string;
  /** The workbench, when this person may edit this experiment there. */
  editHref: string | undefined;
  onClose: () => void;
}) {
  const items = useExperimentRunItems({
    projectId,
    experimentId,
    runId: fresh && metric ? runs.at(-1)?.runId : undefined,
    timestamps: runs.at(-1)?.timestamps,
  });
  const run = items.data;
  useRefetchWhenStale({
    active: items.endedBeforeRuns,
    stamp: run?.runId ?? "",
    requeue: runsQuery.requeue,
  });
  const targets = run ? targetResultsOf(run) : NO_TARGETS;
  const testedOn = run ? testedOnOf(run) : undefined;
  // A live run's cost in the list is read ahead of its items, so it is compared once it has ended.
  const latest = runs.at(-1);
  const ended = latest?.timestamps.finishedAt != null || latest?.timestamps.stoppedAt != null;
  const costNote = costNoteOf({
    ended,
    reused: !!run && !!latest && costsExceedRun({ run, runCostUsd: runCost(latest) }),
  });
  // Half-done items of a run that has ended are not drawn while the newer ones are on their way.
  const itemsBehind = !!run && items.itemsBehind;
  const shown = itemsBehind ? undefined : run;
  const runsBehind = hasRuns && !fresh && !!runsQuery.data && !runsQuery.isError;

  return (
    <ListTable.SpanRow
      columns={LIST_COLUMN_COUNT}
      data-testid={`experiment-details-${experimentId}`}
    >
      <Box
        // as wide as what is visible, not as the table: a wide table scrolls under the panel
        position="sticky"
        left={0}
        width={PANEL_WIDTH}
        bg="bg.subtle"
        borderLeftWidth="2px"
        borderLeftColor="orange.solid"
        borderTopWidth="1px"
        borderTopColor="border.muted"
        paddingLeft="54px"
        paddingRight={4}
        paddingY={2}
        onClick={(e) => e.stopPropagation()}
      >
        {!hasRuns && (
          <Text textStyle="bodySm" color="fg.muted" paddingY={2}>
            No runs yet.
          </Text>
        )}
        {(runsQuery.isLoading ||
          items.isLoading ||
          itemsBehind ||
          (runsBehind && runsQuery.busy) ||
          (hasRuns && !runsQuery.data && !runsQuery.isError)) && (
          <SkeletonRows rows={2} label="Loading targets" />
        )}
        {runsBehind && !runsQuery.busy && (
          <Banner
            status="warning"
            placement="inline"
            title="These runs are not up to date yet"
            action={<BannerAction onClick={() => void runsQuery.requeue()}>Try again</BannerAction>}
          >
            The list reports a newer run than the one loaded.
          </Banner>
        )}
        {runsQuery.isError && (
          <LoadErrorBanner
            error={runsQuery.error}
            title="Couldn't load the runs of this experiment"
            onRetry={() => void runsQuery.requeue()}
          />
        )}
        {!runsQuery.isError && items.isError && (
          <LoadErrorBanner
            error={items.error}
            title="Couldn't load the results of this run"
            onRetry={() => void items.refetch()}
          />
        )}
        {!!runsQuery.data && !metric && (
          <Text textStyle="bodySm" color="fg.muted" paddingY={2}>
            {noMetricNote(runs)}
          </Text>
        )}
        {shown && metric && testedOn && (
          <ExperimentTestedOn testedOn={testedOn} datasetName={datasetName} />
        )}
        {shown && metric && targets.length > 0 && (
          <ExperimentTargetsTable
            targets={targets}
            metric={metric}
            runNumber={runs.length}
            costNote={costNote}
          />
        )}
        {shown && metric && targets.length === 0 && (
          <Text textStyle="bodySm" color="fg.muted" paddingY={2}>
            No targets scored yet.
          </Text>
        )}
        {metric && runs.length > 1 && (
          <ExperimentRunsTable runs={runs} metric={metric} resultsHref={resultsHref} />
        )}
        <Flex justify="flex-end" gap={1} paddingBottom={1}>
          {hasRuns && (
            <Button asChild size="sm" variant="ghost">
              <Link href={resultsHref} aria-label={`View results of ${displayName}`}>
                <Eye size={14} /> View results
              </Link>
            </Button>
          )}
          {editHref && (
            <Button asChild size="sm" variant="ghost">
              <Link href={editHref} aria-label={`Edit ${displayName}`}>
                <Pencil size={14} /> Edit
              </Link>
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Close details of ${displayName}`}
            onClick={onClose}
          >
            <ChevronUp size={14} /> Close
          </Button>
        </Flex>
      </Box>
    </ListTable.SpanRow>
  );
}
