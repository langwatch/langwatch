import { HStack, Text } from "@langwatch/design-system/primitives";
import {
  type SimulationRunStatus as ScenarioRunStatus,
  SimulationVerdict as Verdict,
} from "@langwatch/scenario-contract";

import {
  CONSOLE_COLORS,
  STATUS_COLOR_MAP,
  STATUS_DISPLAY_TEXT_MAP,
  VERDICT_COLOR_MAP,
} from "../../../model/simulation-console/constants.ts";

interface StatusDisplayProps {
  status?: ScenarioRunStatus;
  verdict?: Verdict;
}

export function StatusDisplay({ status, verdict }: StatusDisplayProps) {
  const getStatusColor = () => {
    // A stored verdict outside the enum falls through to the status colour.
    const verdictColor = verdict ? VERDICT_COLOR_MAP[verdict] : undefined;
    if (verdictColor) return verdictColor;
    if (status !== undefined) return STATUS_COLOR_MAP[status];
    return CONSOLE_COLORS.failureColor;
  };

  const getStatusText = () => {
    if (verdict === Verdict.SUCCESS) return "PASSED";
    if (verdict === Verdict.FAILURE) return "FAILED";
    if (verdict) return "INCONCLUSIVE";
    if (status !== undefined) {
      return STATUS_DISPLAY_TEXT_MAP[status];
    }
    return undefined;
  };

  return (
    <HStack>
      <Text color={CONSOLE_COLORS.keyText}>Status:</Text>
      <Text color={getStatusColor()} fontWeight="bold">
        {getStatusText()}
      </Text>
    </HStack>
  );
}
