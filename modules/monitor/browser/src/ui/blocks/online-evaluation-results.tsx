/**
 * The Results tab's body: result, runs, cost, why some were not judged, the chart marking where
 * each new version started, the label share, the score spread and one row per version.
 * Spec: modules/monitor/specs/online-evaluation-results-screens.feature.
 */

import { Card } from "@langwatch/design-system/card";
import { ChartEmptyState } from "@langwatch/design-system/chart-empty-state";
import { DailyBarChart } from "@langwatch/design-system/daily-bar-chart";
import { ListTable } from "@langwatch/design-system/list-table";
import { MeterBar } from "@langwatch/design-system/meter-bar";
import { Box, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { StatTile, StatTileFigure, StatTileGrid } from "@langwatch/design-system/stat-tile";
import { TimeSeriesChart, type TimeSeriesMarker } from "@langwatch/design-system/time-series-chart";
import type { OnlineEvaluationResults } from "@langwatch/evaluation-contract";

import { useMonitorHost } from "../../model/monitor-host.ts";
import { bucketEndOf, type ResultTracesHrefOf } from "../../model/online-evaluation-drilldown.ts";
import {
  bucketLabelOf,
  bucketLabelsOf,
  costHintOf,
  costWordsOf,
  failureReasonGroupsOf,
  type FailureReasonGroup,
  formatCount,
  formatPercent,
  formatScore,
  headlineOf,
  judgedNounOf,
  momentOf,
  notJudgedWordsOf,
  resultOf,
  type MatchReading,
  versionNameOf,
} from "../../model/online-evaluation-results-words.ts";
import type { TopicTiles } from "../../model/online-evaluation-topics.ts";
import { ReasonTracesLink, ResultTracesLinks } from "../elements/result-traces-links.tsx";
import { CostWords, ResultBar } from "../elements/result-words.tsx";

type Granularity = OnlineEvaluationResults["window"]["granularity"];

const PER: Record<Granularity, string> = { hour: "per hour", day: "per day", week: "per week" };

type LabelOf = (start: number) => string;

/** One label per bucket the window and its versions name, told apart on a repeated hour. */
function labelOfResults({
  results,
  timeZone,
}: {
  results: OnlineEvaluationResults;
  timeZone: string;
}): LabelOf {
  const { granularity } = results.window;
  const starts = [
    ...results.series.map((point) => point.start),
    ...results.versions.flatMap((version) => version.series.map((point) => point.start)),
  ];
  const labels = bucketLabelsOf({ starts, granularity, timeZone });
  return (start) => labels.get(start) ?? bucketLabelOf({ start, granularity, timeZone });
}

/** The chart's series: the pass rate, the mean score, or the judged count for label results. */
function chartOf({ results, label }: { results: OnlineEvaluationResults; label: LabelOf }) {
  if (results.metric === "pass_rate") {
    return {
      title: "Pass rate",
      name: "Pass rate",
      points: results.series.flatMap((point) =>
        point.passRate === null
          ? []
          : [{ label: label(point.start), value: point.passRate, start: point.start }],
      ),
      formatValue: ({ value }: { value: number }) => formatPercent(value),
    };
  }
  if (results.metric === "score") {
    return {
      title: "Mean score",
      name: "Mean score",
      points: results.series.flatMap((point) =>
        point.meanScore === null
          ? []
          : [{ label: label(point.start), value: point.meanScore, start: point.start }],
      ),
      formatValue: ({ value }: { value: number }) => formatScore(value),
    };
  }
  return {
    title: "Judged",
    name: "Judged",
    points: results.series.map((point) => ({
      label: label(point.start),
      value: point.runs,
      start: point.start,
    })),
    // A trace judged again after the dedup window counts twice, so the count reads as judged.
    formatValue: ({ value }: { value: number }) => `${formatCount(value)} judged`,
    formatTick: ({ value }: { value: number }) => formatCount(value),
  };
}

/**
 * Whether a version in the window scored outside a pass or fail answer, whose scores are only 0 or
 * 1. A window may mix a score version with a later pass or fail one.
 */
function hasScoredVersion(results: OnlineEvaluationResults): boolean {
  if (results.metric !== "pass_rate") return true;
  return results.versions.some(({ totals }) => totals.scoreCount > 0 && totals.passCount === 0);
}

/** Whether a bucket holds a value for the chart's metric. */
function hasResult({
  metric,
  point,
}: {
  metric: OnlineEvaluationResults["metric"];
  point: OnlineEvaluationResults["series"][number];
}): boolean {
  if (metric === "pass_rate") return point.passRate !== null;
  if (metric === "score") return point.meanScore !== null;
  return point.runs > 0;
}

/** A dashed mark at the bucket where each version after the first started, on a drawn point. */
function markersOf({
  results,
  drawn,
  label: labelOf,
}: {
  results: OnlineEvaluationResults;
  drawn: ReadonlySet<string>;
  label: LabelOf;
}): TimeSeriesMarker[] {
  return results.versions.slice(1).flatMap((version) => {
    // An errors-only first day has no value of its own, so the mark moves to its first result.
    const first = version.series.find(
      (point) => hasResult({ metric: results.metric, point }) && drawn.has(labelOf(point.start)),
    );
    return first ? [{ label: labelOf(first.start), name: versionNameOf(version.version) }] : [];
  });
}

function LabelShares({ results }: { results: OnlineEvaluationResults }) {
  return (
    <Card title="Share of labels" description="Most common first" padding="lg">
      <VStack align="stretch" gap={2.5} data-testid="results-label-share">
        {results.totals.labels.map((entry) => (
          <HStack
            key={`${entry.grouped ? "grouped" : "label"}:${entry.label}`}
            gap={3}
            data-testid="results-label-row"
          >
            <Text textStyle="sm" width="180px" flexShrink={0} truncate title={entry.label}>
              {entry.grouped ? "Other labels" : entry.label}
            </Text>
            <Box flex={1} minWidth={0}>
              <MeterBar width="full" height="8px" fillRatio={entry.share} fillColor="fg.subtle" />
            </Box>
            <Text textStyle="sm" width="48px" textAlign="end" fontVariantNumeric="tabular-nums">
              {formatPercent(entry.share)}
            </Text>
            <Text
              textStyle="xs"
              color="fg.muted"
              width="64px"
              textAlign="end"
              fontVariantNumeric="tabular-nums"
            >
              {formatCount(entry.count)}
            </Text>
          </HStack>
        ))}
      </VStack>
    </Card>
  );
}

/** Why results failed with an error or were skipped, the most frequent reason first. */
function FailureReasons({
  groups,
  level,
  hrefOf,
}: {
  groups: FailureReasonGroup[];
  level: string | undefined;
  /** The traces behind one group, when the screen can open them. */
  hrefOf?: ((status: FailureReasonGroup["status"]) => string) | undefined;
}) {
  return (
    <Card
      title={`Why some ${judgedNounOf(level).many} were not judged`}
      description="Most frequent reasons first"
      padding="lg"
      data-testid="results-failure-reasons"
    >
      <VStack align="stretch" gap={4}>
        {groups.map((group) => (
          <VStack
            key={group.status}
            align="stretch"
            gap={2}
            data-testid={`results-failure-reasons-${group.status}`}
          >
            <HStack gap={3}>
              <Text textStyle="xs" fontWeight="medium" color="fg.muted" flex={1}>
                {group.title}
              </Text>
              {hrefOf && <ReasonTracesLink href={hrefOf(group.status)} />}
            </HStack>
            {group.reasons.map((reason) => (
              <HStack
                key={reason.message}
                gap={3}
                align="start"
                data-testid="results-failure-reason"
              >
                <Text textStyle="sm" flex={1} minWidth={0} wordBreak="break-word">
                  {reason.message}
                </Text>
                <Text
                  textStyle="sm"
                  color="fg.muted"
                  flexShrink={0}
                  textAlign="end"
                  fontVariantNumeric="tabular-nums"
                >
                  {reason.count}
                </Text>
              </HStack>
            ))}
          </VStack>
        ))}
      </VStack>
    </Card>
  );
}

function ScoreSpread({
  histogram,
}: {
  histogram: NonNullable<OnlineEvaluationResults["scoreHistogram"]>;
}) {
  const bars = histogram.bins.map((bin) => ({
    value: bin.count,
    title: `${formatScore(bin.from)} to ${formatScore(bin.to)}: ${formatCount(bin.count)} scores`,
  }));
  const mid = (histogram.min + histogram.max) / 2;
  return (
    <Card title="Score spread" description="Ten equal bins, lowest to highest score" padding="lg">
      <DailyBarChart
        bars={bars}
        axis={[formatScore(histogram.min), formatScore(mid), formatScore(histogram.max)]}
        summary={`Score spread from ${formatScore(histogram.min)} to ${formatScore(histogram.max)}: ${bars
          .map((bar) => bar.title)
          .join(", ")}.`}
        height="120px"
        colorPalette="blue"
        data-testid="results-score-spread"
      />
    </Card>
  );
}

function Versions({
  results,
  canViewCost,
  timeZone,
  matches,
  level,
}: {
  results: OnlineEvaluationResults;
  canViewCost: boolean;
  timeZone: string;
  matches: MatchReading | undefined;
  level: string | undefined;
}) {
  return (
    <Card title="By version" padding="none">
      <ListTable>
        <ListTable.Header>
          <ListTable.Row>
            <ListTable.ColumnHeader width="14%">Version</ListTable.ColumnHeader>
            <ListTable.ColumnHeader width="24%">Ran</ListTable.ColumnHeader>
            <ListTable.ColumnHeader width="12%">Judged</ListTable.ColumnHeader>
            <ListTable.ColumnHeader width="36%">Result</ListTable.ColumnHeader>
            <ListTable.ColumnHeader width="14%">Cost</ListTable.ColumnHeader>
          </ListTable.Row>
        </ListTable.Header>
        <ListTable.Body>
          {results.versions.map((version) => {
            const name = versionNameOf(version.version);
            return (
              <ListTable.Row key={name} data-testid={`results-version-${name}`}>
                <ListTable.Cell>
                  <Text textStyle="sm" fontWeight="medium">
                    {name}
                  </Text>
                </ListTable.Cell>
                <ListTable.Cell>
                  <Text textStyle="sm" color="fg.muted">
                    {`${momentOf({ at: version.firstRunAt, timeZone })} to ${momentOf({
                      at: version.lastRunAt,
                      timeZone,
                    })}`}
                  </Text>
                </ListTable.Cell>
                <ListTable.Cell>
                  <Text textStyle="sm" fontVariantNumeric="tabular-nums">
                    {formatCount(version.totals.runs)}
                  </Text>
                </ListTable.Cell>
                <ListTable.Cell>
                  <ResultBar
                    result={resultOf({
                      metric: results.metric,
                      totals: version.totals,
                      matches,
                      level,
                    })}
                  />
                </ListTable.Cell>
                <ListTable.Cell>
                  <CostWords
                    costUsd={version.totals.costUsd}
                    canViewCost={canViewCost}
                    testId={`results-version-cost-${name}`}
                  />
                </ListTable.Cell>
              </ListTable.Row>
            );
          })}
        </ListTable.Body>
      </ListTable>
    </Card>
  );
}

/** The headline and Judged tiles over the results themselves. */
function resultTilesOf({
  results,
  matches,
  level,
}: {
  results: OnlineEvaluationResults;
  matches: MatchReading | undefined;
  level: string | undefined;
}): TopicTiles {
  const { metric, totals } = results;
  return { headline: headlineOf({ metric, totals, matches, level }), judged: totals.runs };
}

export function OnlineEvaluationResultsBody({
  results,
  canViewCost,
  timeZone,
  matches,
  level,
  showsLabelShares = true,
  topicTiles,
  tracesHrefOf,
}: {
  results: OnlineEvaluationResults;
  canViewCost: boolean;
  timeZone: string;
  /** Set for a deterministic evaluation, whose verdicts read as matches. */
  matches?: MatchReading | undefined;
  /** The evaluation's level, so counts name traces or conversations. */
  level?: string | undefined;
  /** False when another card already shows the labels, as the Topics card does. */
  showsLabelShares?: boolean;
  /** A topic clustering evaluation's tiles, as the Topics card counts; null loading. */
  topicTiles?: TopicTiles | "unavailable" | null | undefined;
  /** The trace explorer behind the results, when the screen can open it. */
  tracesHrefOf?: ResultTracesHrefOf | undefined;
}) {
  const host = useMonitorHost();
  const { totals } = results;
  const reasonGroups = failureReasonGroupsOf({ reasons: results.failureReasons, level });
  const { start, end } = results.window;
  const reasonsHrefOf = tracesHrefOf
    ? (verdict: FailureReasonGroup["status"]) => tracesHrefOf({ start, end, verdict })
    : undefined;
  const failureReasons =
    reasonGroups.length > 0 ? (
      <FailureReasons groups={reasonGroups} level={level} hrefOf={reasonsHrefOf} />
    ) : null;
  if (totals.runs + totals.errors === 0) {
    return (
      <VStack align="stretch" gap={4}>
        <Card padding="lg" data-testid="results-empty">
          <ChartEmptyState
            title="Nothing judged in this window"
            description="This evaluation judged nothing in this window. Pick a longer one, or check that traces match what it evaluates."
            height="220px"
          />
        </Card>
        {failureReasons}
      </VStack>
    );
  }

  const counted =
    topicTiles === undefined ? resultTilesOf({ results, matches, level }) : topicTiles;
  const pending = counted === "unavailable" ? "Unavailable" : "Loading";
  const tiles = counted === "unavailable" ? null : counted;
  const cost = costWordsOf({ costUsd: totals.costUsd, canViewCost });
  const label = labelOfResults({ results, timeZone });
  const chart = chartOf({ results, label });
  const drawn = new Set(chart.points.map((point) => point.label));
  const per = PER[results.window.granularity];
  const starts = results.series.map((point) => point.start);
  const openPoint = tracesHrefOf
    ? ({ index }: { index: number }) => {
        const point = chart.points[index];
        if (!point) return;
        const pointEnd = bucketEndOf({ starts, start: point.start, windowEnd: end });
        host.navigate(tracesHrefOf({ start: point.start, end: pointEnd }));
      }
    : undefined;

  return (
    <VStack align="stretch" gap={4}>
      <StatTileGrid columns={3}>
        <StatTile
          label={tiles?.headline?.label ?? "Result"}
          hint={tiles?.headline?.hint}
          data-testid="results-headline"
        >
          <StatTileFigure muted={!tiles?.headline}>
            {tiles ? (tiles.headline?.value ?? "No result") : pending}
          </StatTileFigure>
        </StatTile>
        <StatTile
          label="Judged"
          hint={notJudgedWordsOf({ totals, level })}
          data-testid="results-runs"
        >
          <StatTileFigure muted={!tiles}>
            {tiles ? formatCount(tiles.judged) : pending}
          </StatTileFigure>
        </StatTile>
        <StatTile
          label="Cost"
          hint={cost.known ? "in this window" : costHintOf({ canViewCost })}
          data-testid="results-cost"
        >
          <StatTileFigure muted={!cost.known}>{cost.text}</StatTileFigure>
        </StatTile>
      </StatTileGrid>

      {failureReasons}

      <Card
        title={chart.title}
        description={openPoint ? `${per}, click a point to open its traces` : per}
        padding="lg"
        actions={
          tracesHrefOf && (
            <ResultTracesLinks
              results={results}
              tracesHrefOf={tracesHrefOf}
              showsFailed={matches === undefined}
            />
          )
        }
      >
        <TimeSeriesChart
          onPointClick={openPoint}
          label={`${chart.title} ${per}`}
          series={[{ name: chart.name, points: chart.points }]}
          formatValue={chart.formatValue}
          formatTick={"formatTick" in chart ? chart.formatTick : undefined}
          markers={markersOf({ results, drawn, label })}
          emptyDescription="Nothing was judged in this window."
          data-testid="results-chart"
        />
      </Card>

      {showsLabelShares && totals.labels.length > 0 && <LabelShares results={results} />}
      {results.scoreHistogram && hasScoredVersion(results) && (
        <ScoreSpread histogram={results.scoreHistogram} />
      )}
      {results.versions.length > 0 && (
        <Versions
          results={results}
          canViewCost={canViewCost}
          timeZone={timeZone}
          matches={matches}
          level={level}
        />
      )}
    </VStack>
  );
}
