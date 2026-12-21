/**
 * The metrics above a single run's table: every evaluator, then cost and latency, each a strip of
 * dots (one per row, hover for its summary, click to go to it) over a faint average line.
 * Spec: modules/experiment/specs/experiment-single-run-metrics.feature
 */
import { Box, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { system } from "@langwatch/design-system/system";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { type KeyboardEvent, type ReactNode, useState } from "react";

import { collapsedPreviewOf } from "../../../model/batch-evaluation-results.row-height.ts";
import {
  type MetricDistribution,
  type MetricPoint,
  type MetricRowSummary,
  formatRowCost,
  positionOnAxis,
  rowSummaryTextOf,
  type SingleRunMetrics,
} from "../../../model/batch-evaluation-results.single-run-metrics.ts";
import { OutputText } from "./output-text.tsx";
import { formatLatency } from "./presentation.tsx";

const STRIP_HEIGHT = 120;
const STRIP_WIDTH = 96;
const DOT_RADIUS = 4;
const DOT_COLOR = system.token.var("colors.chart.2");
const SURFACE = system.token.var("colors.bg.subtle");
const AXIS_COLOR = system.token.var("colors.border");
const AVERAGE_COLOR = system.token.var("colors.fg.subtle");
const PAD_Y = 8;

const roundScore = (value: number) => String(Number(value.toFixed(2)));

const formatMetricValue = ({
  kind,
  value,
}: {
  kind: MetricDistribution["kind"];
  value: number;
}): string => {
  if (kind === "passRate") return `${Math.round(value * 100)}%`;
  if (kind === "cost") return formatRowCost(value);
  if (kind === "duration") return formatLatency(value);
  return roundScore(value);
};

/** One row's value: a pass-rate dot is that row's verdict, not a percentage. */
const formatPointValue = ({ kind, value }: { kind: MetricDistribution["kind"]; value: number }) => {
  if (kind === "passRate") return value === 1 ? "Passed" : "Failed";
  return formatMetricValue({ kind, value });
};

/** A spread from 0 to 1 that does not repeat soon, so dots of equal value fan out sideways. */
const jitterOf = (index: number) => (index * 0.618_034) % 1;

/** The start of the row's input or output, drawn the way the table's cells draw it. */
const SummaryExcerpt = ({ label, text }: { label: string; text: string }) => {
  if (!text) return null;
  const { preview, isCut } = collapsedPreviewOf({ text, rowHeight: "s" });
  return (
    <VStack align="start" gap={0.5} width="full">
      <Text textStyle="micro" opacity={0.7}>
        {label}
      </Text>
      <Box maxHeight="96px" overflow="hidden" width="full">
        <OutputText text={preview} isTruncated={isCut} />
      </Box>
    </VStack>
  );
};

const DotSummary = ({
  metric,
  point,
  summary,
}: {
  metric: MetricDistribution;
  point: MetricPoint;
  summary: MetricRowSummary | undefined;
}) => {
  const text = rowSummaryTextOf(summary);
  return (
    <VStack align="start" gap={2} data-testid="metric-dot-summary">
      <HStack justify="space-between" width="full" gap={3}>
        <Text textStyle="caption" fontWeight="semibold">
          Row {point.rowIndex + 1}
        </Text>
        <Text textStyle="caption">
          {metric.name}:{" "}
          <Box as="span" fontWeight="semibold">
            {formatPointValue({ kind: metric.kind, value: point.value })}
          </Box>
        </Text>
      </HStack>
      <SummaryExcerpt label="Input" text={text.input} />
      <SummaryExcerpt label="Output" text={text.output} />
    </VStack>
  );
};

const DOT_MOVES: Readonly<Record<string, (index: number, count: number) => number>> = {
  ArrowRight: (index, count) => Math.min(count - 1, index + 1),
  ArrowUp: (index, count) => Math.min(count - 1, index + 1),
  ArrowLeft: (index) => Math.max(0, index - 1),
  ArrowDown: (index) => Math.max(0, index - 1),
  Home: () => 0,
  End: (_index, count) => count - 1,
};

/** Arrow keys move between a strip's dots: the strip is one tab stop however many rows it has. */
const moveFocus = ({ event, index }: { event: KeyboardEvent<SVGCircleElement>; index: number }) => {
  const move = DOT_MOVES[event.key];
  const dots = event.currentTarget.ownerSVGElement?.querySelectorAll<SVGCircleElement>(
    '[data-testid="metric-dot"]',
  );
  if (!move || !dots) return false;
  dots[move(index, dots.length)]?.focus();
  return true;
};

const MetricDot = ({
  metric,
  point,
  index,
  tabbable,
  summary,
  cx,
  cy,
  onSelectRow,
  onFocusDot,
}: {
  metric: MetricDistribution;
  point: MetricPoint;
  index: number;
  tabbable: boolean;
  summary: MetricRowSummary | undefined;
  cx: number;
  cy: number;
  onSelectRow?: (rowIndex: number) => void;
  onFocusDot: (index: number) => void;
}) => {
  const select = () => onSelectRow?.(point.rowIndex);
  const onKeyDown = (event: KeyboardEvent<SVGCircleElement>) => {
    const isSelect = event.key === "Enter" || event.key === " ";
    if (!isSelect && !moveFocus({ event, index })) return;
    event.preventDefault();
    if (isSelect) select();
  };
  return (
    <Tooltip
      content={<DotSummary metric={metric} point={point} summary={summary} />}
      positioning={{ placement: "top" }}
      openDelay={100}
      contentProps={{ maxWidth: "360px" }}
      lazyMount
      unmountOnExit
    >
      <circle
        cx={cx}
        cy={cy}
        r={DOT_RADIUS}
        fill={DOT_COLOR}
        stroke={SURFACE}
        strokeWidth={1.5}
        tabIndex={tabbable ? 0 : -1}
        onFocus={() => onFocusDot(index)}
        aria-label={`Row ${point.rowIndex + 1}: ${formatPointValue({ kind: metric.kind, value: point.value })}, show in the table`}
        style={{ cursor: "pointer" }}
        onClick={select}
        onKeyDown={onKeyDown}
        data-testid="metric-dot"
        data-row-index={point.rowIndex}
      />
    </Tooltip>
  );
};

type DotProps = Readonly<{
  rowSummaries: SingleRunMetrics["rowSummaries"];
  onSelectRow?: (rowIndex: number) => void;
}>;

const DotStrip = ({
  metric,
  rowSummaries,
  onSelectRow,
}: DotProps & { metric: MetricDistribution }) => {
  const [focusedDot, setFocusedDot] = useState(0);
  const plotHeight = STRIP_HEIGHT - PAD_Y * 2;
  const yOf = (value: number) =>
    PAD_Y + (1 - positionOnAxis({ value, domain: metric.domain })) * plotHeight;
  const spread = STRIP_WIDTH - DOT_RADIUS * 4;
  const averageY = yOf(metric.average);
  const [low, high] = metric.domain;
  const label = `${metric.name}: average ${formatMetricValue({ kind: metric.kind, value: metric.average })} over ${metric.points.length} rows`;

  return (
    <HStack gap={1} align="stretch">
      <VStack justify="space-between" align="end" paddingY={0.5} minWidth="28px">
        <Text textStyle="micro" color="fg.muted">
          {formatMetricValue({ kind: metric.kind, value: high })}
        </Text>
        <Text textStyle="micro" color="fg.muted">
          {formatMetricValue({ kind: metric.kind, value: low })}
        </Text>
      </VStack>
      <svg width={STRIP_WIDTH} height={STRIP_HEIGHT} style={{ flexShrink: 0 }}>
        <title>{label}</title>
        <line x1={0} x2={0} y1={PAD_Y} y2={STRIP_HEIGHT - PAD_Y} stroke={AXIS_COLOR} />
        <line
          x1={2}
          x2={STRIP_WIDTH - 2}
          y1={averageY}
          y2={averageY}
          stroke={AVERAGE_COLOR}
          strokeOpacity={0.6}
          strokeWidth={1}
          strokeLinecap="round"
          data-testid="metric-average-line"
        />
        {metric.points.map((point, index) => (
          <MetricDot
            key={point.rowIndex}
            metric={metric}
            point={point}
            index={index}
            tabbable={index === Math.min(focusedDot, metric.points.length - 1)}
            summary={rowSummaries.get(point.rowIndex)}
            cx={DOT_RADIUS * 2 + jitterOf(index) * spread}
            cy={yOf(point.value)}
            onSelectRow={onSelectRow}
            onFocusDot={setFocusedDot}
          />
        ))}
      </svg>
    </HStack>
  );
};

const MetricColumn = ({ metric, ...dots }: DotProps & { metric: MetricDistribution }) => (
  <VStack
    align="stretch"
    gap={1}
    minWidth={`${STRIP_WIDTH + 36}px`}
    maxWidth={`${STRIP_WIDTH + 72}px`}
    flexShrink={0}
    data-testid={`single-run-metric-${metric.id}`}
  >
    <Text textStyle="xs" color="fg.muted" lineClamp={2} minHeight="2lh" title={metric.name}>
      {metric.name}
    </Text>
    <DotStrip metric={metric} {...dots} />
    <HStack gap={1} align="baseline">
      <Text textStyle="md" fontWeight="semibold" data-testid="metric-average">
        {formatMetricValue({ kind: metric.kind, value: metric.average })}
      </Text>
      <Text textStyle="micro" color="fg.muted">
        {metric.kind === "passRate" ? "passed" : "average"}
      </Text>
    </HStack>
  </VStack>
);

const MetricCard = ({
  title,
  testId,
  children,
}: {
  title: string;
  testId: string;
  children: ReactNode;
}) => (
  <Box
    flexShrink={0}
    bg="bg.subtle"
    border="1px solid"
    borderColor="border"
    borderRadius="md"
    padding={3}
    data-testid={testId}
  >
    <Text fontSize="xs" fontWeight="medium" marginBottom={2}>
      {title}
    </Text>
    <HStack gap={4} align="start">
      {children}
    </HStack>
  </Box>
);

export const SingleRunMetricsStrip = ({
  metrics,
  visible,
  onSelectRow,
}: {
  metrics: SingleRunMetrics | null;
  visible: boolean;
  /** Takes the reader to a row in the table, when a dot is clicked. */
  onSelectRow?: (rowIndex: number) => void;
}) => {
  if (!visible || !metrics) return null;
  const dots: DotProps = { rowSummaries: metrics.rowSummaries, onSelectRow };
  return (
    <HStack
      overflowX="auto"
      gap={4}
      align="stretch"
      paddingX={2}
      paddingBottom={2}
      marginBottom={2}
      flexShrink={0}
      data-testid="single-run-metrics"
    >
      {metrics.evaluators.length > 0 && (
        <MetricCard title="Evaluators" testId="single-run-metrics-evaluators">
          {metrics.evaluators.map((metric) => (
            <MetricColumn key={metric.id} metric={metric} {...dots} />
          ))}
        </MetricCard>
      )}
      {metrics.cost && (
        <MetricCard title="Cost" testId="single-run-metrics-cost">
          <MetricColumn metric={metrics.cost} {...dots} />
        </MetricCard>
      )}
      {metrics.duration && (
        <MetricCard title="Latency" testId="single-run-metrics-latency">
          <MetricColumn metric={metrics.duration} {...dots} />
        </MetricCard>
      )}
    </HStack>
  );
};
