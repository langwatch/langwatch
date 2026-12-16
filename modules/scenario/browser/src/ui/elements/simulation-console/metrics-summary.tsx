import { HStack, Text, VStack } from "@langwatch/design-system/primitives";
import type { ScenarioResults } from "@langwatch/scenario-contract";

import { CONSOLE_COLORS } from "../../../model/simulation-console/constants.ts";

interface MetricsSummaryProps {
  results?: ScenarioResults | null;
  durationInMs?: number;
}

/**
 * Metrics summary component
 * Single Responsibility: Displays scenario metrics including success criteria, rate, and duration
 */
export function MetricsSummary({ results, durationInMs }: MetricsSummaryProps) {
  const metCount = results?.metCriteria?.length || 0;
  const unmetCount = results?.unmetCriteria?.length || 0;
  const totalCriteria = metCount + unmetCount;
  const hasCriteria = totalCriteria > 0;
  const successRate = hasCriteria ? ((metCount / totalCriteria) * 100).toFixed(1) : "0.0";
  const duration = durationInMs ? (durationInMs / 1000).toFixed(2) : "0.00";

  return (
    <VStack align="start" gap={1}>
      {hasCriteria && (
        <>
          <HStack>
            <Text color={CONSOLE_COLORS.keyText}>Success Criteria:</Text>
            <Text color={metCount > 0 ? CONSOLE_COLORS.successColor : CONSOLE_COLORS.failureColor}>
              {metCount}/{totalCriteria}
            </Text>
          </HStack>
          <HStack>
            <Text color={CONSOLE_COLORS.keyText}>Success Rate:</Text>
            <Text
              color={
                parseFloat(successRate) > 50
                  ? CONSOLE_COLORS.successColor
                  : CONSOLE_COLORS.failureColor
              }
            >
              {successRate}%
            </Text>
          </HStack>
        </>
      )}
      <HStack>
        <Text color={CONSOLE_COLORS.keyText}>Duration:</Text>
        <Text color={CONSOLE_COLORS.consoleText}>{duration}s</Text>
      </HStack>
    </VStack>
  );
}
