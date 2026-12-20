/**
 * The metrics above a single run's table: every evaluator side by side, then cost and latency.
 * Each metric is a strip of dots, one per row, with its average drawn across and written above.
 * Spec: modules/experiment/specs/experiment-single-run-metrics.feature
 */
import { formatCost } from "@langwatch/design-system/metric-value-formatters";
import { Box, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { system } from "@langwatch/design-system/system";
import type { ReactNode } from "react";

import {
  type MetricDistribution,
  positionOnAxis,
  type SingleRunMetrics,
} from "../../../model/batch-evaluation-results.single-run-metrics.ts";
import { formatLatency } from "./presentation.tsx";

const STRIP_HEIGHT = 120;
const STRIP_WIDTH = 96;
const DOT_RADIUS = 4;
const DOT_COLOR = system.token.var("colors.chart.1");
const SURFACE = system.token.var("colors.bg.subtle");
const AVERAGE_COLOR = system.token.var("colors.fg");
const AXIS_COLOR = system.token.var("colors.border");
const PAD_Y = 8;

const roundScore = (value: number) => String(Number(value.toFixed(2)));

export const formatMetricValue = ({
  kind,
  value,
}: {
  kind: MetricDistribution["kind"];
  value: number;
}): string => {
  if (kind === "passRate") return `${Math.round(value * 100)}%`;
  if (kind === "cost") return value === 0 ? "$0" : formatCost(value);
  if (kind === "duration") return formatLatency(value);
  return roundScore(value);
};

/** A spread from 0 to 1 that does not repeat soon, so dots of equal value fan out sideways. */
const jitterOf = (index: number) => (index * 0.618_034) % 1;

const DotStrip = ({ metric }: { metric: MetricDistribution }) => {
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
        {metric.points.map((point, index) => (
          <circle
            key={point.rowIndex}
            cx={DOT_RADIUS * 2 + jitterOf(index) * spread}
            cy={yOf(point.value)}
            r={DOT_RADIUS}
            fill={DOT_COLOR}
            fillOpacity={0.55}
            stroke={SURFACE}
            strokeWidth={1}
            data-testid="metric-dot"
          >
            <title>{`Row ${point.rowIndex + 1}: ${formatMetricValue({ kind: metric.kind, value: point.value })}`}</title>
          </circle>
        ))}
        <line
          x1={2}
          x2={STRIP_WIDTH - 2}
          y1={averageY}
          y2={averageY}
          stroke={AVERAGE_COLOR}
          strokeWidth={2}
          strokeLinecap="round"
        >
          <title>{label}</title>
        </line>
      </svg>
    </HStack>
  );
};

const MetricColumn = ({ metric }: { metric: MetricDistribution }) => (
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
    <HStack gap={1} align="baseline">
      <Text textStyle="md" fontWeight="semibold" data-testid="metric-average">
        {formatMetricValue({ kind: metric.kind, value: metric.average })}
      </Text>
      <Text textStyle="micro" color="fg.muted">
        {metric.kind === "passRate" ? "passed" : "average"}
      </Text>
    </HStack>
    <DotStrip metric={metric} />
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
}: {
  metrics: SingleRunMetrics | null;
  visible: boolean;
}) => {
  if (!visible || !metrics) return null;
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
            <MetricColumn key={metric.id} metric={metric} />
          ))}
        </MetricCard>
      )}
      {metrics.cost && (
        <MetricCard title="Cost" testId="single-run-metrics-cost">
          <MetricColumn metric={metrics.cost} />
        </MetricCard>
      )}
      {metrics.duration && (
        <MetricCard title="Latency" testId="single-run-metrics-latency">
          <MetricColumn metric={metrics.duration} />
        </MetricCard>
      )}
    </HStack>
  );
};
