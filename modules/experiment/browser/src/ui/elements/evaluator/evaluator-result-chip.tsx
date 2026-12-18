/**
 * Read-only chip displaying evaluator result status. Shared by the
 * Evaluations V3 workbench and the batch results page; for the interactive
 * edit/remove version see `experiments-v3/components/TargetSection/evaluator-chip.tsx`.
 */
import {
  Box,
  Circle,
  HStack,
  Icon,
  Spinner,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { useInteractiveTooltip } from "@langwatch/design-system/use-interactive-tooltip";
import { type ParsedEvaluationResult, parseEvaluationResult } from "@langwatch/evaluator-contract";
import { LuChevronRight, LuCircleX } from "react-icons/lu";

import {
  EVALUATION_STATUS_COLORS,
  getStatusLabel,
} from "../../../model/evaluator/evaluation-results.ts";

export type EvaluationStatus = ParsedEvaluationResult["status"];

export type EvaluatorResultChipProps = {
  /** Display name of the evaluator */
  name: string;
  /** The raw result to parse and display */
  result: unknown;
  /** Override status (e.g., for showing running when target finished but evaluator pending) */
  statusOverride?: EvaluationStatus;
  /** Optional evaluator inputs (data= from evaluation.log) to display in tooltip */
  inputs?: Record<string, unknown>;
  /** Optional children to render after the chip content (e.g., dropdown trigger) */
  children?: React.ReactNode;
  /** Buttons at the foot of the popover, such as filtering the table by this result. */
  actions?: React.ReactNode;
};

/**
 * Sub-tooltip content for displaying evaluator inputs data
 */
const DataTooltipContent = ({ inputs }: { inputs: Record<string, unknown> }) => (
  <VStack align="stretch" gap={1} padding={2} maxWidth="300px">
    <Text textStyle="caption" fontWeight="semibold" color="fg" marginBottom={1}>
      Evaluator Inputs
    </Text>
    <Box
      textStyle="monoSm"

      color="fg.muted"
      whiteSpace="pre-wrap"
      wordBreak="break-word"
      maxHeight="250px"
      overflow="auto"
    >
      {JSON.stringify(inputs, null, 2)}
    </Box>
  </VStack>
);

/**
 * Base read-only result chip. With inputs, `useInteractiveTooltip` drives
 * tooltip state by hand so the nested Data sub-tooltip works.
 */
export function EvaluatorResultChip({
  name,
  result,
  statusOverride,
  inputs,
  children,
  actions,
}: EvaluatorResultChipProps) {
  const parsed = parseEvaluationResult(result);
  const status = statusOverride ?? parsed.status;
  const { score, label, details } = parsed;
  const statusColor = EVALUATION_STATUS_COLORS[status];

  // Use interactive tooltip when we have inputs (nested tooltip)
  const hasInputs = inputs && Object.keys(inputs).length > 0;
  const { isOpen, handleMouseEnter, handleMouseLeave } = useInteractiveTooltip(150);

  // Format inline result display
  const getInlineResult = () => {
    if (status === "pending") return null;

    // Show spinner when running
    if (status === "running") {
      return <Spinner size="xs" color="fg.muted" />;
    }

    // Show error icon for error status
    if (status === "error") {
      return <Icon as={LuCircleX} color={statusColor} boxSize="12px" />;
    }

    if (score !== undefined) {
      return (
        <Text textStyle="micro" fontWeight="semibold">
          {score.toFixed(2)}
        </Text>
      );
    }
    if (label) {
      return (
        <Text textStyle="micro" fontWeight="medium" maxWidth="60px" truncate>
          {label}
        </Text>
      );
    }
    return null;
  };

  // Build tooltip content
  const tooltipContent =
    status !== "pending" ? (
      <VStack align="stretch" gap={1} padding={2}>
        {score !== undefined && (
          <HStack justify="space-between" gap={4}>
            <Text textStyle="caption" color="fg.muted">
              Score:
            </Text>
            <Text textStyle="caption" fontWeight="semibold" color="fg">
              {score.toFixed(2)}
            </Text>
          </HStack>
        )}
        {label && (
          <HStack justify="space-between" gap={4}>
            <Text textStyle="caption" color="fg.muted">
              Label:
            </Text>
            <Text textStyle="caption" fontWeight="semibold" color="fg">
              {label}
            </Text>
          </HStack>
        )}
        <HStack justify="space-between" gap={4}>
          <Text textStyle="caption" color="fg.muted">
            Status:
          </Text>
          <Text textStyle="caption" fontWeight="semibold" color={statusColor}>
            {getStatusLabel(status)}
          </Text>
        </HStack>
        {details && (
          <Box marginTop={1}>
            <Text textStyle="caption" color="fg.subtle" marginBottom={0.5}>
              Details:
            </Text>
            <Text
              textStyle="caption"
              color="fg.muted"
              whiteSpace="pre-wrap"
              maxHeight="200px"
              overflow="auto"
            >
              {details}
            </Text>
          </Box>
        )}
        {/* Data sub-tooltip - only shown when inputs exist */}
        {hasInputs && (
          <Tooltip
            content={<DataTooltipContent inputs={inputs} />}
            positioning={{ placement: "right" }}
            openDelay={100}
            closeOnScroll={false}
            interactive
          >
            <HStack
              justify="space-between"
              cursor="pointer"
              _hover={{ bg: "bg.muted" }}
              marginX={-2}
              paddingX={2}
              paddingY={1}
              borderRadius="md"
              marginTop={1}
            >
              <Text textStyle="caption" color="fg.muted">
                Data
              </Text>
              <Icon as={LuChevronRight} boxSize={3} color="fg.subtle" />
            </HStack>
          </Tooltip>
        )}
      </VStack>
    ) : (
      <Text textStyle="caption">Pending</Text>
    );
  const popoverContent = actions ? (
    <VStack align="stretch" gap={0}>
      {tooltipContent}
      <Box borderTopWidth="1px" borderColor="border.muted" padding={1}>
        {actions}
      </Box>
    </VStack>
  ) : (
    tooltipContent
  );

  const chipContent = (
    <HStack
      gap={1.5}
      paddingX={2}
      paddingY={1}
      borderRadius="md"
      borderWidth="1px"
      borderColor="border"
      bg="bg.panel"
      textStyle="micro"
      fontWeight="medium"
      cursor="default"
      onMouseEnter={hasInputs ? handleMouseEnter : undefined}
      onMouseLeave={hasInputs ? handleMouseLeave : undefined}
    >
      {/* Status indicator - spinning for running, static for others */}
      {status === "running" ? (
        <Box flexShrink={0}>
          <Spinner size="xs" color="fg.muted" marginBottom="-0.5" />
        </Box>
      ) : (
        <Circle size="10px" bg={statusColor} flexShrink={0} />
      )}
      <Text>{name}</Text>
      {/* Inline result (score, label, or error icon) */}
      {status !== "running" && getInlineResult()}
      {children}
    </HStack>
  );

  // closeOnScroll stays off: the details box scrolls internally, and zag's
  // default listener would dismiss the popover on the first wheel tick.
  if (hasInputs) {
    return (
      <Tooltip
        content={popoverContent}
        contentProps={{
          onMouseEnter: handleMouseEnter,
          onMouseLeave: handleMouseLeave,
        }}
        positioning={{ placement: "top" }}
        open={isOpen}
        closeOnScroll={false}
        interactive
      >
        {chipContent}
      </Tooltip>
    );
  }

  // Simple tooltip when no inputs
  return (
    <Tooltip
      content={popoverContent}
      positioning={{ placement: "top" }}
      openDelay={200}
      closeDelay={200}
      closeOnScroll={false}
      interactive
    >
      {chipContent}
    </Tooltip>
  );
}

/**
 * Re-export utilities for convenience
 */
export { EVALUATION_STATUS_COLORS, getStatusLabel };
