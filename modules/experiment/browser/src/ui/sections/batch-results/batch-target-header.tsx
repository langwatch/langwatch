import { formatCost } from "@langwatch/design-system/metric-value-formatters";
/**
 * BatchTargetHeader - Header component for target columns in batch results table.
 *
 * Shows target name with icon and summary statistics (similar to V3 TargetHeader).
 */
import { Badge, Box, HStack, Icon, Text, VStack } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { memo, type ReactNode } from "react";
import {
  LuChevronRight,
  LuCircleCheck,
  LuClock,
  LuCode,
  LuFileText,
  LuTriangleAlert,
  LuTriangleRight,
} from "react-icons/lu";

import { agentLabelText } from "../../../model/batch-evaluation-results.agent-label.ts";
import { MetricStatsTooltip } from "../../elements/batch-results/metric-stats-tooltip.tsx";
import { ColorfulBlockIcon, type StudioPalette } from "../../elements/workflow/workflow-icons.tsx";
import type { BatchTargetAggregate } from "../batch-evaluation-results.aggregates.ts";
import type { BatchTargetColumn } from "../batch-evaluation-results.types.ts";
import {
  formatLatency,
  formatScore,
  getPassRateGradientColor,
  PassRateCircle,
  useInteractiveTooltip,
} from "./presentation.tsx";

type BatchTargetHeaderProps = {
  target: BatchTargetColumn;
  aggregates: BatchTargetAggregate | null;
  /** Color indicator to show next to target name (for chart correlation) */
  colorIndicator?: string;
  /** The column's filter button, drawn at the end of the header. */
  controls?: ReactNode;
  /** Wraps the target's name in the column's sort control. */
  sortName?: (name: ReactNode) => ReactNode;
};

/**
 * Formats a pass rate for display.
 */
const formatPassRate = (passRate: number | null): string => {
  if (passRate === null) return "-";
  return `${Math.round(passRate)}%`;
};

const PassRateCoverageChip = ({
  completedRows,
  totalRows,
}: {
  completedRows: number;
  totalRows: number;
}) => {
  if (totalRows === 0 || completedRows >= totalRows) return null;

  return (
    <HStack gap={1}>
      <Icon as={LuTriangleAlert} boxSize={3} color="orange.fg" />
      <Text color="orange.fg" fontWeight="medium">
        {completedRows}/{totalRows}
      </Text>
    </HStack>
  );
};

/**
 * Summary statistics tooltip content.
 */
const SummaryTooltipContent = ({ aggregates }: { aggregates: BatchTargetAggregate }) => (
  <VStack align="stretch" gap={0} textStyle="caption" minWidth="230px" color="fg">
    <VStack align="stretch" gap={2} padding={2}>
      {/* Progress */}
      <HStack justify="space-between">
        <Text color="fg.muted">Rows</Text>
        <Text fontWeight="medium">
          {aggregates.completedRows}/{aggregates.totalRows}
          {aggregates.errorRows > 0 && (
            <Text as="span" color="red.fg" marginLeft={1}>
              ({aggregates.errorRows} {aggregates.errorRows === 1 ? "error" : "errors"})
            </Text>
          )}
        </Text>
      </HStack>

      {/* Pass Rate */}
      {aggregates.overallPassRate !== null && (
        <HStack justify="space-between">
          <Text color="fg.muted">Pass Rate</Text>
          <HStack gap={1.5}>
            <PassRateCircle passRate={aggregates.overallPassRate} />
            <Text fontWeight="medium" color={getPassRateGradientColor(aggregates.overallPassRate)}>
              {formatPassRate(aggregates.overallPassRate)}
            </Text>
          </HStack>
        </HStack>
      )}

      {/* Average Score */}
      {aggregates.overallAverageScore !== null && (
        <HStack justify="space-between">
          <Text color="fg.muted">Avg Score</Text>
          <Text fontWeight="medium">{formatScore(aggregates.overallAverageScore)}</Text>
        </HStack>
      )}

      {/* Average Latency - with stats breakdown */}
      {aggregates.latencyStats && (
        <Tooltip
          content={
            <MetricStatsTooltip stats={aggregates.latencyStats} formatValue={formatLatency} />
          }
          positioning={{ placement: "right" }}
          openDelay={100}
          interactive
        >
          <HStack
            justify="space-between"
            cursor="pointer"
            _hover={{ bg: "bg.muted" }}
            marginX={-2}
            paddingX={2}
            paddingY={0.5}
            borderRadius="md"
          >
            <Text color="fg.muted">Avg Latency</Text>
            <HStack gap={1}>
              <Icon as={LuClock} color="fg.muted" boxSize={3} />
              <Text fontWeight="medium">{formatLatency(aggregates.averageLatency)}</Text>
              <Icon as={LuChevronRight} boxSize={3} color="fg.subtle" />
            </HStack>
          </HStack>
        </Tooltip>
      )}

      {/* Total Cost - with stats breakdown */}
      {aggregates.costStats && (
        <Tooltip
          content={<MetricStatsTooltip stats={aggregates.costStats} formatValue={formatCost} />}
          positioning={{ placement: "right" }}
          openDelay={100}
          interactive
        >
          <HStack
            justify="space-between"
            cursor="pointer"
            _hover={{ bg: "bg.muted" }}
            marginX={-2}
            paddingX={2}
            paddingY={0.5}
            borderRadius="md"
          >
            <Text color="fg.muted">Total Cost</Text>
            <HStack gap={1}>
              <Text fontWeight="medium">{formatCost(aggregates.totalCost)}</Text>
              <Icon as={LuChevronRight} boxSize={3} color="fg.subtle" />
            </HStack>
          </HStack>
        </Tooltip>
      )}

      {/* Total Execution Time */}
      {aggregates.totalDuration !== null && (
        <HStack justify="space-between">
          <Text color="fg.muted">Execution Time</Text>
          <Text fontWeight="medium">{formatLatency(aggregates.totalDuration)}</Text>
        </HStack>
      )}
    </VStack>

    {/* Per-evaluator breakdown */}
    {aggregates.evaluators.length > 0 && (
      <>
        <Box borderTopWidth="1px" borderColor="border.emphasized" />
        <VStack align="stretch" gap={2} padding={2}>
          <Text color="fg" fontWeight="semibold">
            Evaluators
          </Text>
          {aggregates.evaluators.map((evaluator) => (
            <HStack key={evaluator.evaluatorId} justify="space-between">
              <Text color="fg.muted" truncate maxWidth="150px">
                {evaluator.evaluatorName}
              </Text>
              <HStack gap={2}>
                {evaluator.passRate !== null && (
                  <HStack gap={1}>
                    <PassRateCircle passRate={evaluator.passRate} size="8px" />
                    <Text textStyle="micro" color={getPassRateGradientColor(evaluator.passRate)}>
                      {formatPassRate(evaluator.passRate)}
                    </Text>
                  </HStack>
                )}
                {evaluator.averageScore !== null && (
                  <Text textStyle="micro" color="fg.muted">
                    {formatScore(evaluator.averageScore)}
                  </Text>
                )}
                {evaluator.errors > 0 && (
                  <Text textStyle="micro" color="red.fg">
                    {evaluator.errors} {evaluator.errors === 1 ? "error" : "errors"}
                  </Text>
                )}
              </HStack>
            </HStack>
          ))}
        </VStack>
      </>
    )}
  </VStack>
);

/**
 * Compact summary badge shown in header.
 */
const SummaryBadge = memo(function SummaryBadge({
  aggregates,
}: {
  aggregates: BatchTargetAggregate;
}) {
  const hasResults =
    aggregates.completedRows > 0 || aggregates.errorRows > 0 || aggregates.totalCost !== null;

  const { isOpen, handleMouseEnter, handleMouseLeave } = useInteractiveTooltip(150);

  if (!hasResults) return null;

  return (
    <Tooltip
      content={<SummaryTooltipContent aggregates={aggregates} />}
      contentProps={{
        padding: 0,
        onMouseEnter: handleMouseEnter,
        onMouseLeave: handleMouseLeave,
      }}
      positioning={{ placement: "bottom" }}
      open={isOpen}
      interactive
    >
      <HStack
        gap={2}
        textStyle="micro"
        color="fg.muted"
        paddingX={2}
        paddingY={0.5}
        borderRadius="lg"
        border="1px solid"
        borderColor="border"
        cursor="default"
        _hover={{ borderColor: "border.emphasized", bg: "bg.muted" }}
        data-testid="target-summary-badge"
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
      >
        {/*
          A run that is over reports a rate for the rows that answered. Without
          the count beside it, a column at 30 of 40 rows reads as finished and
          invites a comparison against a column that did answer every row.
        */}
        <PassRateCoverageChip
          completedRows={aggregates.completedRows}
          totalRows={aggregates.totalRows}
        />

        {(aggregates.overallPassRate !== null || aggregates.overallAverageScore !== null) && (
          <Text fontWeight="600">Score</Text>
        )}

        {/* Pass rate */}
        {aggregates.overallPassRate !== null && (
          <HStack gap={1}>
            <PassRateCircle passRate={aggregates.overallPassRate} />
            <Text color={getPassRateGradientColor(aggregates.overallPassRate)} fontWeight="medium">
              {formatPassRate(aggregates.overallPassRate)}
            </Text>
          </HStack>
        )}

        {/* Average score */}
        {aggregates.overallAverageScore !== null && (
          <HStack gap={1}>
            <LuTriangleRight />
            <Text color="fg.muted">{formatScore(aggregates.overallAverageScore)}</Text>
          </HStack>
        )}

        {/* Average latency (compact) */}
        {aggregates.averageLatency !== null && (
          <HStack gap={1}>
            <LuClock size={12} />
            <Text fontWeight="medium">{formatLatency(aggregates.averageLatency)}</Text>
          </HStack>
        )}

        {/* Total cost - show when no evaluators */}
        {aggregates.totalCost !== null &&
          aggregates.overallPassRate === null &&
          aggregates.overallAverageScore === null && (
            <HStack gap={1}>
              <Text color="fg.muted">{formatCost(aggregates.totalCost)}</Text>
            </HStack>
          )}

        {/* Errors indicator */}
        {aggregates.errorRows > 0 && (
          <Text color="red.fg" fontWeight="medium">
            {aggregates.errorRows} {aggregates.errorRows === 1 ? "error" : "errors"}
          </Text>
        )}
      </HStack>
    </Tooltip>
  );
});

/**
 * Target header with name, icon, and summary statistics.
 */
export const BatchTargetHeader = memo(function BatchTargetHeader({
  target,
  aggregates,
  colorIndicator,
  controls,
  sortName = (name) => name,
}: BatchTargetHeaderProps) {
  // Determine icon based on target type
  const getTargetIcon = () => {
    if (target.type === "prompt") {
      return <LuFileText size={12} />;
    }
    if (target.type === "agent") {
      return <LuCode size={12} />;
    }
    if (target.type === "evaluator") {
      return <LuCircleCheck size={12} />;
    }
    // Legacy type - use generic icon
    return <LuFileText size={12} />;
  };

  /** Palettes follow the studio node kinds in workflow-icons.tsx. */
  const getTargetPalette = (): StudioPalette => {
    if (target.type === "prompt") return "green";
    if (target.type === "agent") return "cyan";
    if (target.type === "evaluator") return "green";
    return "gray";
  };

  return (
    <HStack gap={2} width="full">
      <HStack gap={2} flex={1} minWidth={0}>
        {/* Color indicator for chart correlation */}
        {colorIndicator && (
          <Box width="10px" height="10px" borderRadius="sm" bg={colorIndicator} flexShrink={0} />
        )}
        <ColorfulBlockIcon colorPalette={getTargetPalette()} size="xs" icon={getTargetIcon()} />
        {sortName(
          <Text textStyle="label" truncate>
            {target.displayName ?? target.name}
          </Text>,
        )}
        {target.type === "agent" && target.agentLabel && (
          <Tooltip
            content={
              target.agentVersion
                ? `Ran version ${target.agentVersion}, deployed as ${target.agentLabel} when the run started`
                : `Ran the agent version deployed as ${target.agentLabel}`
            }
          >
            <Badge
              size="xs"
              variant="subtle"
              flexShrink={0}
              data-testid={`batch-target-agent-label-${target.id}`}
            >
              {agentLabelText({ label: target.agentLabel, version: target.agentVersion })}
            </Badge>
          </Tooltip>
        )}
      </HStack>

      {/* Summary badge */}
      {aggregates && <SummaryBadge aggregates={aggregates} />}
      {controls}
    </HStack>
  );
});
