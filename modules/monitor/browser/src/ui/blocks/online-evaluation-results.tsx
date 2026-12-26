/**
 * The Results tab's body: result, runs, cost, the chart marking where each new version started,
 * the label share, the score spread, one row per version, and last why some were not judged.
 * Spec: modules/monitor/specs/online-evaluation-results-screens.feature.
 */

import { Card } from "@langwatch/design-system/card";
import { ChartEmptyState } from "@langwatch/design-system/chart-empty-state";
import { DailyBarChart, type DailyBar } from "@langwatch/design-system/daily-bar-chart";
import { ListTable } from "@langwatch/design-system/list-table";
import { MeterBar } from "@langwatch/design-system/meter-bar";
import { Badge, Box, Button, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { StatTile, StatTileFigure, StatTileGrid } from "@langwatch/design-system/stat-tile";
import type { OnlineEvaluationResults } from "@langwatch/evaluation-contract";
import { type ReactNode, type Ref, useRef, useState } from "react";

import { useMonitorHost } from "../../model/monitor-host.ts";
import { bucketEndOf, type ResultTracesHrefOf } from "../../model/online-evaluation-drilldown.ts";
import { rowResultOf } from "../../model/online-evaluation-list-row.ts";
import {
  allSkippedWordsOf,
  bucketLabelOf,
  bucketLabelsOf,
  costHintOf,
  costWordsOf,
  failureReasonRowsOf,
  type FailureReasonRow,
  formatCount,
  formatPercent,
  formatScore,
  headlineOf,
  judgedNounOf,
  lateTracesWordsOf,
  matchedPassRateOf,
  momentOf,
  notJudgedWordsOf,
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
}): { label: string; name: string }[] {
  return results.versions.slice(1).flatMap((version) => {
    // An errors-only first day has no value of its own, so the mark moves to its first result.
    const first = version.series.find(
      (point) => hasResult({ metric: results.metric, point }) && drawn.has(labelOf(point.start)),
    );
    return first ? [{ label: labelOf(first.start), name: versionNameOf(version.version) }] : [];
  });
}

/** A pass rate at or above this held, and its bar is green; below it dropped, and it is orange. */
const HELD_PASS_RATE = 0.9;

/**
 * One bar per bucket of the window: its value, what hover reads, its colour and version mark. A
 * pass rate or score of 0 is a result, so it draws a sliver that opens; nothing judged draws none.
 */
function barsOf({
  results,
  chart,
  label: labelOf,
  markers,
}: {
  results: OnlineEvaluationResults;
  chart: ReturnType<typeof chartOf>;
  label: LabelOf;
  markers: readonly { label: string; name: string }[];
}): DailyBar[] {
  // Versions that started in the same bucket share its mark: "v8, v9".
  const marked = new Map<string, string>();
  for (const { label, name } of markers) {
    const before = marked.get(label);
    marked.set(label, before === undefined ? name : `${before}, ${name}`);
  }
  const floor = scoreFloorOf(results);
  const valueAt = new Map(chart.points.map((point) => [point.start, point.value]));
  return results.series.map((point) => {
    const label = labelOf(point.start);
    const value = valueAt.get(point.start);
    const held = value !== undefined && value >= HELD_PASS_RATE;
    return {
      value: value === undefined ? 0 : value - floor,
      isResult: value !== undefined && results.metric !== "label" && results.metric !== null,
      title:
        value === undefined
          ? `${label}: nothing judged`
          : `${label}: ${chart.formatValue({ value })}`,
      ...(results.metric === "pass_rate" && value !== undefined
        ? { color: held ? "green.solid" : "orange.solid" }
        : {}),
      ...(marked.has(label) ? { marker: marked.get(label) } : {}),
    };
  });
}

function meanScoresOf(results: OnlineEvaluationResults): number[] {
  return results.series.flatMap((point) => (point.meanScore === null ? [] : [point.meanScore]));
}

/** Where bars start: 0, or the lowest mean score when scores go below it, so -10 is under -1. */
function scoreFloorOf(results: OnlineEvaluationResults): number {
  return results.metric === "score" ? Math.min(0, ...meanScoresOf(results)) : 0;
}

/** The top a bar fills: 1 for a pass rate or a score within 0 to 1, else the busiest bar. */
function barTopOf(results: OnlineEvaluationResults): number | undefined {
  if (results.metric === "pass_rate") return 1;
  if (results.metric === "score") {
    return meanScoresOf(results).every((score) => score >= 0 && score <= 1) ? 1 : undefined;
  }
  return undefined;
}

const middleOf = ({ series }: OnlineEvaluationResults) => Math.floor((series.length - 1) / 2);

/** The first, middle and last bucket's labels, each once. */
function axisOf({ results, label }: { results: OnlineEvaluationResults; label: LabelOf }) {
  const { series } = results;
  const picks = [series[0], series[middleOf(results)], series.at(-1)];
  return [...new Set(picks.flatMap((point) => (point ? [label(point.start)] : [])))];
}

function LabelShares({ results }: { results: OnlineEvaluationResults }) {
  return (
    <Card title="Share of labels" padding="lg">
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

/** The count beside each reason's bar, wide enough for "12,345 conversations". */
const REASON_COUNT_WIDTH = "136px";

/** How many reasons show before "Show N more". */
const REASONS_SHOWN = 5;

const KIND_PALETTE: Record<FailureReasonRow["status"], string> = { error: "red", skipped: "gray" };
const SHARE_FILL: Record<FailureReasonRow["status"], string> = {
  error: "red.solid",
  skipped: "fg.subtle",
};

/** Why results failed with an error or were skipped: one row per reason, most frequent first. */
function FailureReasons({
  rows,
  level,
  hrefOf,
  sectionRef,
}: {
  rows: FailureReasonRow[];
  level: string | undefined;
  /** The traces with one verdict, when the screen can open them. */
  hrefOf?: ((status: FailureReasonRow["status"]) => string) | undefined;
  sectionRef?: Ref<HTMLDivElement> | undefined;
}) {
  const [showsAll, setShowsAll] = useState(false);
  const shown = showsAll ? rows : rows.slice(0, REASONS_SHOWN);
  const hidden = rows.length - shown.length;
  return (
    <Box
      ref={sectionRef}
      tabIndex={-1}
      outline="none"
      scrollMarginTop="72px"
      data-testid="results-failure-reasons"
    >
      <Card
        title={`Why some ${judgedNounOf(level).many} were not judged`}
        padding="none"
        footer={
          hidden > 0 ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setShowsAll(true)}
              data-testid="results-failure-reasons-more"
            >
              {`Show ${hidden} more`}
            </Button>
          ) : undefined
        }
      >
        <ListTable
          headerCase="sentence"
          density="compact"
          tableLayout="fixed"
          minWidth="640px"
          scroll="x"
          scrollLabel={`Reasons some ${judgedNounOf(level).many} were not judged`}
        >
          <ListTable.Body>
            {shown.map((row) => (
              <ListTable.Row
                key={`${row.status}:${row.message}`}
                data-testid="results-failure-reason"
              >
                <ListTable.Cell width="96px">
                  <Badge colorPalette={KIND_PALETTE[row.status]} variant="subtle" size="sm">
                    {row.kind}
                  </Badge>
                </ListTable.Cell>
                <ListTable.Cell>
                  <Text
                    textStyle="sm"
                    truncate
                    title={row.message}
                    data-testid="results-failure-reason-text"
                  >
                    {row.message}
                  </Text>
                </ListTable.Cell>
                <ListTable.Cell width="280px">
                  <HStack gap={3} title={row.shareText} data-testid="results-failure-reason-share">
                    <Box flex={1} minWidth="48px">
                      <MeterBar
                        width="full"
                        height="6px"
                        fillRatio={row.share}
                        fillColor={SHARE_FILL[row.status]}
                        data-testid="results-failure-reason-bar"
                      />
                    </Box>
                    {/* One width on every row, so bar tracks match and shares compare by eye. */}
                    <Text
                      textStyle="sm"
                      color="fg.muted"
                      width={REASON_COUNT_WIDTH}
                      flexShrink={0}
                      truncate
                      textAlign="end"
                      fontVariantNumeric="tabular-nums"
                      data-testid="results-failure-reason-count"
                    >
                      {row.count}
                    </Text>
                  </HStack>
                </ListTable.Cell>
                {hrefOf && (
                  <ListTable.Cell width="104px" align="end">
                    <ReasonTracesLink href={hrefOf(row.status)} />
                  </ListTable.Cell>
                )}
              </ListTable.Row>
            ))}
          </ListTable.Body>
        </ListTable>
      </Card>
    </Box>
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
    <Card title="Score spread" padding="lg">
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
  isTopics,
}: {
  results: OnlineEvaluationResults;
  canViewCost: boolean;
  timeZone: string;
  matches: MatchReading | undefined;
  level: string | undefined;
  isTopics: boolean;
}) {
  return (
    <Card title="By evaluator version" padding="none">
      <ListTable headerCase="sentence">
        <ListTable.Header>
          <ListTable.Row>
            <ListTable.ColumnHeader width="14%">Evaluator version</ListTable.ColumnHeader>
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
                    result={rowResultOf({
                      metric: results.metric,
                      totals: version.totals,
                      matches,
                      level,
                      isTopics,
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

/** One line on the traces that arrived too late to be judged; nothing when none did. */
function LateTraces({ lateTraces }: { lateTraces: number | undefined }) {
  const words = lateTracesWordsOf(lateTraces);
  if (!words) return null;
  return (
    <Text textStyle="sm" color="fg.muted" data-testid="results-late-traces">
      {words}
    </Text>
  );
}

/** What a window without a result says: everything in it was skipped, or nothing ran. */
function emptyWordsOf({
  skipped,
  level,
  hasReasons,
}: {
  skipped: number;
  level: string | undefined;
  hasReasons: boolean;
}) {
  if (skipped > 0) {
    return {
      title: allSkippedWordsOf({ skipped, level }),
      description: `This evaluation judged nothing in this window.${hasReasons ? " The reasons are below." : ""}`,
    };
  }
  return {
    title: "Nothing judged in this window",
    description:
      "This evaluation judged nothing in this window. Pick a longer one, or check that traces match what it evaluates.",
  };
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

/** The tiles over the chart; an evaluation led by its matches also names the rate it charts. */
function ResultTiles({
  results,
  matches,
  level,
  counted,
  noHeadline,
  canViewCost,
  onHintClick,
}: {
  results: OnlineEvaluationResults;
  matches: MatchReading | undefined;
  level: string | undefined;
  counted: TopicTiles | "unavailable" | null;
  noHeadline: string;
  canViewCost: boolean;
  /** Goes to the reasons some were not judged; absent when none was given. */
  onHintClick: (() => void) | undefined;
}) {
  const { totals } = results;
  const pending = counted === "unavailable" ? "Unavailable" : "Loading";
  const tiles = counted === "unavailable" ? null : counted;
  const passRate = matchedPassRateOf({ results, matches });
  const cost = costWordsOf({ costUsd: totals.costUsd, canViewCost });
  return (
    <StatTileGrid columns={passRate ? 4 : 3}>
      <StatTile
        label={tiles?.headline?.label ?? "Result"}
        hint={tiles?.headline?.hint}
        data-testid="results-headline"
      >
        <StatTileFigure muted={!tiles?.headline}>
          {tiles ? (tiles.headline?.value ?? noHeadline) : pending}
        </StatTileFigure>
      </StatTile>
      {passRate && (
        <StatTile label={passRate.label} hint={passRate.hint} data-testid="results-pass-rate">
          <StatTileFigure>{passRate.value}</StatTileFigure>
        </StatTile>
      )}
      <StatTile
        label="Judged"
        hint={notJudgedWordsOf({ totals, level })}
        onHintClick={onHintClick}
        data-testid="results-runs"
      >
        <StatTileFigure muted={!tiles}>
          {tiles ? formatCount(tiles.judged) : pending}
        </StatTileFigure>
      </StatTile>
      <StatTile
        label="Cost"
        hint={cost.known ? undefined : costHintOf({ canViewCost })}
        data-testid="results-cost"
      >
        <StatTileFigure muted={!cost.known}>{cost.text}</StatTileFigure>
      </StatTile>
    </StatTileGrid>
  );
}

export function OnlineEvaluationResultsBody({
  results,
  canViewCost,
  timeZone,
  matches,
  level,
  quiet,
  showsLabelShares = true,
  topicTiles,
  tracesHrefOf,
  afterChart,
}: {
  results: OnlineEvaluationResults;
  canViewCost: boolean;
  timeZone: string;
  /** Set for a deterministic evaluation, whose verdicts read as matches. */
  matches?: MatchReading | undefined;
  /** The evaluation's level, so counts name traces or conversations. */
  level?: string | undefined;
  /** Since when it judged nothing, for an evaluation whose traces stopped coming. */
  quiet?: string | null | undefined;
  /** False when another card already shows the labels, as the Topics card does. */
  showsLabelShares?: boolean;
  /** A topic clustering evaluation's tiles, as the Topics card counts; null loading. */
  topicTiles?: TopicTiles | "unavailable" | null | undefined;
  /** The trace explorer behind the results, when the screen can open it. */
  tracesHrefOf?: ResultTracesHrefOf | undefined;
  /** What sits right under the chart, such as the latest results. */
  afterChart?: ReactNode;
}) {
  const host = useMonitorHost();
  const { totals } = results;
  const reasonsRef = useRef<HTMLDivElement>(null);
  const reasonRows = failureReasonRowsOf({ reasons: results.failureReasons, totals, level });
  const { start, end } = results.window;
  const reasonsHrefOf = tracesHrefOf
    ? (verdict: FailureReasonRow["status"]) => tracesHrefOf({ start, end, verdict })
    : undefined;
  const failureReasons =
    reasonRows.length > 0 ? (
      <FailureReasons
        rows={reasonRows}
        level={level}
        hrefOf={reasonsHrefOf}
        sectionRef={reasonsRef}
      />
    ) : null;
  const scrollToReasons =
    reasonRows.length > 0
      ? () => {
          reasonsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
          // Keyboard users carry on from the reasons, not from the tile they left.
          reasonsRef.current?.focus({ preventScroll: true });
        }
      : undefined;
  const quietNotice = quiet ? (
    <Text textStyle="sm" color="orange.fg" data-testid="results-quiet">
      {quiet}
    </Text>
  ) : null;
  if (totals.runs + totals.errors === 0) {
    return (
      <VStack align="stretch" gap={4}>
        <Card padding="lg" data-testid="results-empty">
          <ChartEmptyState
            {...emptyWordsOf({ skipped: totals.skipped, level, hasReasons: reasonRows.length > 0 })}
            height="220px"
          />
        </Card>
        <LateTraces lateTraces={results.lateTraces} />
        {quietNotice}
        {totals.skipped > 0 && afterChart}
        {failureReasons}
      </VStack>
    );
  }

  const counted =
    topicTiles === undefined ? resultTilesOf({ results, matches, level }) : topicTiles;
  const label = labelOfResults({ results, timeZone });
  const chart = chartOf({ results, label });
  const drawn = new Set(chart.points.map((point) => point.label));
  const per = PER[results.window.granularity];
  const floor = scoreFloorOf(results);
  const reads = floor < 0 ? `${per}, bars start at ${formatScore(floor)}` : per;
  const noHeadline =
    topicTiles === undefined && totals.runs > 0 ? "No verdict or score" : "No result";
  const starts = results.series.map((point) => point.start);
  const openBar = tracesHrefOf
    ? ({ index }: { index: number }) => {
        const point = results.series[index];
        if (!point) return;
        const pointEnd = bucketEndOf({ starts, start: point.start, windowEnd: end });
        host.navigate(tracesHrefOf({ start: point.start, end: pointEnd }));
      }
    : undefined;
  const bars = barsOf({
    results,
    chart,
    label,
    markers: markersOf({ results, drawn, label }),
  });

  return (
    <VStack align="stretch" gap={4}>
      <ResultTiles
        results={results}
        matches={topicTiles === undefined ? matches : undefined}
        level={level}
        counted={counted}
        noHeadline={noHeadline}
        canViewCost={canViewCost}
        onHintClick={scrollToReasons}
      />
      <LateTraces lateTraces={results.lateTraces} />
      {quietNotice}

      {topicTiles === undefined && (
        <Card
          title={chart.title}
          description={reads}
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
          <DailyBarChart
            bars={bars}
            axis={axisOf({ results, label })}
            axisMiddleBar={middleOf(results)}
            summary={`${chart.title} ${per}: ${bars.map((bar) => bar.title).join(", ")}.`}
            height="160px"
            colorPalette="blue"
            max={barTopOf(results)}
            onBarClick={openBar}
            data-testid="results-chart"
          />
        </Card>
      )}

      {afterChart}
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
          isTopics={topicTiles !== undefined}
        />
      )}
      {failureReasons}
    </VStack>
  );
}
