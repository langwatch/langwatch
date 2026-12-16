import { EmptyValue } from "@langwatch/design-system/empty-value";
import { MeterBar } from "@langwatch/design-system/meter-bar";
import { formatLatency } from "@langwatch/design-system/metric-value-formatters";
import { Badge, Box, HStack, Table, Text, VStack } from "@langwatch/design-system/primitives";
import { ProviderIcon } from "@langwatch/design-system/provider-icons";
import { Tooltip } from "@langwatch/design-system/tooltip";

import {
  formatMetricValue,
  formatUsd,
  metricHeader,
  metricNoun,
} from "../../../model/experiments/experiment-list-format.ts";
import { type ListMetric } from "../../../model/experiments/experiment-list-metrics.ts";
import {
  gapOf,
  scoreGapOf,
  tieNoteOf,
} from "../../../model/experiments/experiment-list-target-notes.ts";
import {
  decidedItems,
  MIN_DECIDED_ITEMS_TO_CALL,
  rankTargets,
  type RankedTarget,
} from "../../../model/experiments/experiment-list-target-ranking.ts";
import { type TargetResult } from "../../../model/experiments/experiment-list-targets.ts";
import { PanelTable } from "./panel-table.tsx";

/**
 * Every target of the latest run, best first: provider mark, the metric with a thin bar on its own
 * 0 to 100 scale, the gap to the top target in words, items, cost, p50 latency and failed answers.
 * A tie with the leader is said once above the table, never crowned.
 */
export function ExperimentTargetsTable({
  targets,
  metric,
  runNumber,
  costNote,
}: {
  targets: TargetResult[];
  metric: ListMetric;
  runNumber: number;
  /** Why each target's cost is not shown; the costs are shown without it. */
  costNote?: string;
}) {
  const ranked = rankTargets({ targets, metric });
  const isRate = metric.kind === "passRate";
  const best = ranked[0];
  const second = ranked[1];
  const tooFew =
    isRate &&
    ranked.some(
      (entry) => decidedItems({ target: entry.target, metric }) < MIN_DECIDED_ITEMS_TO_CALL,
    );
  const tieNote = isRate ? tieNoteOf({ ranked, metric }) : undefined;
  const rivalCanBeBeaten = ranked.some(
    (entry) =>
      entry.rank !== 1 &&
      decidedItems({ target: entry.target, metric }) >= MIN_DECIDED_ITEMS_TO_CALL,
  );
  const unscored = targets.filter(
    (target) => !ranked.some((entry) => entry.target.id === target.id),
  );
  const rawGap =
    isRate && best && second && !tieNote
      ? gapOf({ a: best.target, b: second.target, metric, delta: best.value - second.value })
      : undefined;
  // A gap inside noise is never a lead: say it is too thin to call instead of naming a top target.
  const leaderGap = rawGap?.inNoise ? undefined : rawGap;
  const thinNote =
    rawGap?.inNoise && tooFew
      ? {
          lead: "Too few items to call a winner:",
          rest: `a target needs at least ${MIN_DECIDED_ITEMS_TO_CALL} scored items.`,
        }
      : undefined;
  const note = tieNote ?? thinNote;
  const compared = targets.length > 1;
  return (
    <Box paddingY={1.5}>
      <Text textStyle="bodySm">
        <Text as="span" fontWeight="medium">
          Targets in run #{runNumber}
        </Text>
        {!isRate && (
          <Text as="span" color="fg.muted">
            {" · "}
            {metricNoun(metric)}, highest first. No winner is marked: LangWatch stores no better
            direction for a score.
          </Text>
        )}
        {leaderGap && best && second && (
          <Text as="span" color="fg.muted">
            {" · top "}
            <Text as="span" fontWeight="medium" color="fg">
              {best.target.label}
            </Text>{" "}
            {formatMetricValue({ metric, value: best.value })}, {leaderGap.text} of{" "}
            {second.target.label}
          </Text>
        )}
      </Text>
      {note && (
        <Text textStyle="bodySm" color="fg.muted">
          <Text as="span" fontWeight="medium" color="fg">
            {note.lead}
          </Text>{" "}
          {note.rest}
        </Text>
      )}
      <PanelTable marginTop={1}>
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeader width="22%">Target</Table.ColumnHeader>
            <Table.ColumnHeader width="12%" textAlign="end">
              {metricHeader(metric)}
            </Table.ColumnHeader>
            {compared && (
              <Table.ColumnHeader width="18%">
                {best ? `Gap to ${best.target.label}` : ""}
              </Table.ColumnHeader>
            )}
            <Table.ColumnHeader textAlign="end">Items run</Table.ColumnHeader>
            <Table.ColumnHeader textAlign="end">Cost</Table.ColumnHeader>
            <Table.ColumnHeader textAlign="end">Median latency</Table.ColumnHeader>
            <Table.ColumnHeader width="26%">Errors</Table.ColumnHeader>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {[...ranked, ...unscored.map((target) => ({ target, value: undefined, rank: 0 }))].map(
            ({ target, value, rank }) => (
              <TargetRow
                key={target.id}
                target={target}
                value={value}
                rank={rank}
                metric={metric}
                best={best}
                compared={compared}
                costNote={costNote}
                crowned={
                  isRate &&
                  rank === 1 &&
                  !note &&
                  rivalCanBeBeaten &&
                  ranked.length > 1 &&
                  decidedItems({ target, metric }) >= MIN_DECIDED_ITEMS_TO_CALL
                }
                allTop={ranked.length > 0 && ranked.every((entry) => entry.rank === 1)}
              />
            ),
          )}
        </Table.Body>
      </PanelTable>
    </Box>
  );
}

function TargetRow({
  target,
  value,
  rank,
  metric,
  best,
  compared,
  costNote,
  crowned,
  allTop,
}: {
  target: TargetResult;
  value: number | undefined;
  rank: number;
  metric: ListMetric;
  best: RankedTarget | undefined;
  /** More than one target, so there is a gap to the top one to show. */
  compared: boolean;
  costNote: string | undefined;
  crowned: boolean;
  allTop: boolean;
}) {
  const isRate = metric.kind === "passRate";
  const leading = rank === 1 && decidedItems({ target, metric }) >= MIN_DECIDED_ITEMS_TO_CALL;
  const gap =
    isRate && best && value !== undefined && best.target.id !== target.id
      ? gapOf({ a: target, b: best.target, metric, delta: value - best.value })
      : undefined;
  const scoreGap =
    !isRate && best && value !== undefined && best.target.id !== target.id
      ? scoreGapOf({ delta: value - best.value })
      : undefined;
  return (
    <Table.Row data-testid={`target-row-${target.id}`}>
      <Table.Cell minWidth="170px">
        <HStack gap={2} minWidth={0}>
          {target.model && <ProviderIcon model={target.model} size="comfortable" />}
          <Text lineClamp={1} title={target.label}>
            {target.label}
          </Text>
          {crowned && (
            <Badge size="sm" colorPalette="green" variant="subtle">
              best
            </Badge>
          )}
        </HStack>
      </Table.Cell>
      <Table.Cell>
        {value === undefined ? (
          <HStack justify="end">
            <EmptyValue label="Not scored" />
          </HStack>
        ) : (
          <VStack align="end" gap={0.5}>
            <Text
              fontWeight={leading && !allTop ? "semibold" : "medium"}
              fontVariantNumeric="tabular-nums"
            >
              {formatMetricValue({ metric, value })}
            </Text>
            {isRate && (
              <MeterBar
                fillRatio={value / 100}
                width="100%"
                height="3px"
                fillColor={leading ? "blue.solid" : "blue.muted"}
              />
            )}
          </VStack>
        )}
      </Table.Cell>
      {compared && (
        <Table.Cell>
          {gap && !gap.inNoise && (
            <Badge size="sm" variant="subtle" colorPalette={gap.ahead ? "green" : "red"}>
              {gap.text}
            </Badge>
          )}
          {gap?.inNoise && (
            <Text textStyle="caption" color="fg.muted">
              {gap.text}
            </Text>
          )}
          {scoreGap && (
            <Text textStyle="caption" color="fg.muted">
              {scoreGap}
            </Text>
          )}
        </Table.Cell>
      )}
      <Table.Cell textAlign="end" color="fg.muted" fontVariantNumeric="tabular-nums">
        {target.items.toLocaleString("en-US")}
      </Table.Cell>
      <Table.Cell textAlign="end" color="fg.muted" fontVariantNumeric="tabular-nums">
        {costNote ? (
          <Tooltip content={costNote}>
            <span>
              <EmptyValue label={costNote} />
            </span>
          </Tooltip>
        ) : (
          formatUsd(target.costUsd ?? null)
        )}
      </Table.Cell>
      <Table.Cell textAlign="end" color="fg.muted" fontVariantNumeric="tabular-nums">
        {formatLatency(target.p50Ms ?? null)}
      </Table.Cell>
      <Table.Cell>
        {target.errors > 0 ? (
          <Text lineClamp={1} title={target.firstError}>
            <Text as="span" color="orange.fg">
              {target.errors} {target.errors === 1 ? "error" : "errors"}
            </Text>
            {target.firstError && (
              <Text as="span" color="fg.muted">
                {" · “"}
                {target.firstError}”
              </Text>
            )}
          </Text>
        ) : (
          <Text color="fg.muted">none</Text>
        )}
      </Table.Cell>
    </Table.Row>
  );
}
