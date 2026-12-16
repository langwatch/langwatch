import { Box, Text, VStack } from "@langwatch/design-system/primitives";
import {
  deriveCriterionResults,
  type ScenarioCriterionResult,
  type ScenarioCriterionStatus,
  type SimulationRunResult as ScenarioResults,
} from "@langwatch/scenario-contract";

import { CONSOLE_COLORS, type ConsoleColor } from "../../../model/simulation-console/constants.ts";
import { LogLine } from "./log-line.tsx";

interface CriteriaDetailsProps {
  results?: ScenarioResults | null;
}

const CRITERIA_GROUPS: readonly {
  status: ScenarioCriterionStatus;
  title: string;
  mark: string;
  color: ConsoleColor;
}[] = [
  { status: "passed", title: "Met criteria", mark: "✓", color: CONSOLE_COLORS.successColor },
  { status: "failed", title: "Unmet criteria", mark: "✗", color: CONSOLE_COLORS.failureColor },
  {
    status: "inconclusive",
    title: "Could not check",
    mark: "?",
    color: CONSOLE_COLORS.warningColor,
  },
];

/** The group's heading carries the outcome colour and mark; its criteria read as plain log text. */
function CriteriaGroup({
  title,
  mark,
  color,
  criteria,
}: {
  title: string;
  mark: string;
  color: ConsoleColor;
  criteria: readonly ScenarioCriterionResult[];
}) {
  if (criteria.length === 0) return null;
  return (
    <LogLine kind="judge">
      <Text color={color} fontWeight="semibold" mb={1}>
        {mark} {title} ({criteria.length}):
      </Text>
      <VStack align="start" gap={1} pl={2}>
        {criteria.map((result, idx) => (
          <Box key={idx}>
            <Text color={CONSOLE_COLORS.consoleText} fontSize="sm">
              • {result.criterion}
            </Text>
            {result.reasoning ? (
              <Text color={CONSOLE_COLORS.keyText} fontSize="xs" pl={3} whiteSpace="pre-wrap">
                {result.reasoning}
              </Text>
            ) : null}
          </Box>
        ))}
      </VStack>
    </LogLine>
  );
}

export function CriteriaDetails({ results }: CriteriaDetailsProps) {
  if (!results) return null;
  const criteria = deriveCriterionResults({
    criteria: results.criteria,
    metCriteria: results.metCriteria ?? [],
    unmetCriteria: results.unmetCriteria ?? [],
    inconclusiveCriteria: results.inconclusiveCriteria,
  });

  return (
    <VStack align="start" gap={3} width="100%">
      {CRITERIA_GROUPS.map((group) => (
        <CriteriaGroup
          key={group.status}
          title={group.title}
          mark={group.mark}
          color={group.color}
          criteria={criteria.filter(
            (result: ScenarioCriterionResult) => result.status === group.status,
          )}
        />
      ))}

      {results.reasoning && (
        <LogLine kind="judge">
          <Text color={CONSOLE_COLORS.keyText} fontWeight="semibold" mb={1}>
            Reasoning:
          </Text>
          <Text color={CONSOLE_COLORS.consoleText} fontSize="sm" pl={2} whiteSpace="pre-wrap">
            {results.reasoning}
          </Text>
        </LogLine>
      )}
    </VStack>
  );
}
