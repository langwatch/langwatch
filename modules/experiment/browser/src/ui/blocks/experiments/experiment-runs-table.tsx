import { Link } from "@langwatch/browser-host/link";
import { EmptyValue } from "@langwatch/design-system/empty-value";
import { FormattedDate } from "@langwatch/design-system/formatted-date";
import { Box, Table, Text } from "@langwatch/design-system/primitives";
import type { ExperimentRun } from "@langwatch/experiment-contract";
import { nowInstant, readableDate } from "@langwatch/time";

import {
  metricHeader,
  describeChange,
  formatMetricValue,
  formatUsd,
  metricNoun,
} from "../../../model/experiments/experiment-list-format.ts";
import {
  changeOfRun,
  pooledValue,
  runCost,
  type ListMetric,
} from "../../../model/experiments/experiment-list-metrics.ts";
import {
  RUN_STATUS_LABELS,
  runStatusOf,
} from "../../../model/experiments/experiment-list-run-status.ts";
import { ChangeChip } from "./change-chip.tsx";
import { PanelTable } from "./panel-table.tsx";

const RUNS_SHOWN = 8;

const labelOf = (run: ExperimentRun) =>
  run.workflowVersion
    ? `v${run.workflowVersion.version} · ${run.workflowVersion.commitMessage}`
    : run.runId;

/** One run's own results page: the experiment's results with that run picked. */
export const runResultsHref = ({ resultsHref, runId }: { resultsHref: string; runId: string }) =>
  `${resultsHref}?runId=${encodeURIComponent(runId)}`;

/**
 * Every run, newest first, each linking to its own results: start, the metric over all targets,
 * the change, cost and state.
 */
export function ExperimentRunsTable({
  runs,
  metric,
  resultsHref,
}: {
  /** Oldest first, so the index is the run number. */
  runs: ExperimentRun[];
  metric: ListMetric;
  resultsHref: string;
}) {
  const nowMs = nowInstant().epochMilliseconds;
  const shown = runs
    .map((run, index) => ({ run, index }))
    .reverse()
    .slice(0, RUNS_SHOWN);
  return (
    <Box paddingY={1.5}>
      <Text textStyle="bodySm">
        <Text as="span" fontWeight="medium">
          Every run, newest first
        </Text>
        <Text as="span" color="fg.muted">
          {" · "}
          {metricNoun(metric)} of {metric.label}, all targets of each run. Open a run to see its
          results
        </Text>
      </Text>
      <PanelTable marginTop={1}>
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeader width="6%">Run</Table.ColumnHeader>
            <Table.ColumnHeader width="16%">Started</Table.ColumnHeader>
            <Table.ColumnHeader width="22%">Version</Table.ColumnHeader>
            <Table.ColumnHeader textAlign="end">{metricHeader(metric)}</Table.ColumnHeader>
            <Table.ColumnHeader>vs the run before</Table.ColumnHeader>
            <Table.ColumnHeader textAlign="end">Cost</Table.ColumnHeader>
            <Table.ColumnHeader>Status</Table.ColumnHeader>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {shown.map(({ run, index }) => {
            const value = pooledValue({ run, metric });
            const change = changeOfRun({ runs, index, metric });
            const status = runStatusOf({
              runsSummary: { count: 1, latestRun: { timestamps: run.timestamps } },
              nowMs,
            });
            return (
              <Table.Row key={run.runId}>
                <Table.Cell fontVariantNumeric="tabular-nums">
                  <Link
                    href={runResultsHref({ resultsHref, runId: run.runId })}
                    aria-label={`Results of run #${index + 1}`}
                    color="fg"
                    textDecoration="underline"
                    textDecorationColor="border.emphasized"
                    onClick={(e) => e.stopPropagation()}
                  >
                    #{index + 1}
                  </Link>
                </Table.Cell>
                <Table.Cell whiteSpace="nowrap" color="fg.muted">
                  <FormattedDate value={readableDate(run.timestamps.createdAt).getTime()} />
                </Table.Cell>
                <Table.Cell color="fg.muted" maxWidth="0">
                  <Text lineClamp={1} fontFamily="mono" fontSize="xs" title={labelOf(run)}>
                    {labelOf(run)}
                  </Text>
                </Table.Cell>
                <Table.Cell textAlign="end" fontWeight="medium" fontVariantNumeric="tabular-nums">
                  {value === undefined ? (
                    <EmptyValue label="No value" />
                  ) : (
                    formatMetricValue({ metric, value })
                  )}
                </Table.Cell>
                <Table.Cell>
                  {status === "running" ? (
                    <Text color="fg.muted">still running</Text>
                  ) : (
                    <ChangeOrNote
                      change={change}
                      kind={metric.kind}
                      note={noteOfChange({
                        index,
                        hasValue: value !== undefined,
                        label: metric.label,
                      })}
                    />
                  )}
                </Table.Cell>
                <Table.Cell textAlign="end" color="fg.muted" fontVariantNumeric="tabular-nums">
                  {formatUsd(runCost(run) ?? null)}
                </Table.Cell>
                <Table.Cell color="fg.muted">
                  {status === "none" ? "" : RUN_STATUS_LABELS[status]}
                </Table.Cell>
              </Table.Row>
            );
          })}
        </Table.Body>
      </PanelTable>
      {runs.length > RUNS_SHOWN && (
        <Text textStyle="caption" color="fg.muted" marginTop={1}>
          Showing {RUNS_SHOWN} of {runs.length} runs.{" "}
          <Link href={resultsHref} color="fg" textDecoration="underline">
            See all of them
          </Link>
        </Text>
      )}
    </Box>
  );
}

function noteOfChange({
  index,
  hasValue,
  label,
}: {
  index: number;
  hasValue: boolean;
  label: string;
}): string {
  if (index === 0) return "first run";
  return hasValue ? `no earlier ${label} score` : `no ${label} score`;
}

function ChangeOrNote({
  change,
  kind,
  note,
}: {
  change: { delta: number; againstRunNumber: number } | undefined;
  kind: ListMetric["kind"];
  note: string;
}) {
  if (!change) return <Text color="fg.muted">{note}</Text>;
  return (
    <ChangeChip
      change={describeChange({ delta: change.delta, kind, against: change.againstRunNumber })}
    />
  );
}
