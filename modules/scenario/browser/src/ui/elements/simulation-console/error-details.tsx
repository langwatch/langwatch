import { Box, Text, VStack } from "@langwatch/design-system/primitives";
import { resolveScenarioError, scenarioErrorTitle } from "@langwatch/scenario-contract";

import { CONSOLE_COLORS } from "../../../model/simulation-console/constants.ts";
import { LogLine } from "./log-line.tsx";

interface ErrorDetailsProps {
  error: string;
}

/**
 * Error details component: the handled error as an `error` line, its hint as a `warn` line.
 * @see /scenario-contract
 */
export function ErrorDetails({ error }: ErrorDetailsProps) {
  const handled = resolveScenarioError(error);

  return (
    <VStack align="start" gap={2} width="100%" data-testid="scenario-handled-error">
      <LogLine kind="error">
        <Text color={CONSOLE_COLORS.failureColor} fontWeight="semibold" mb={1}>
          {scenarioErrorTitle(handled.code)}
        </Text>
        <Box pl={2}>
          <Text color={CONSOLE_COLORS.consoleText} fontSize="sm">
            {handled.message}
          </Text>
        </Box>
      </LogLine>
      {handled.hint && (
        <LogLine kind="warning">
          <Text
            color={CONSOLE_COLORS.warningColor}
            fontSize="sm"
            data-testid="scenario-handled-error-hint"
          >
            {handled.hint}
          </Text>
        </LogLine>
      )}
    </VStack>
  );
}
