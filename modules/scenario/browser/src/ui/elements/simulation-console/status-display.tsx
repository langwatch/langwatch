import { HStack, Text, type Tokens } from "@langwatch/design-system/primitives";
import {
  SimulationRunStatus as ScenarioRunStatus,
  SimulationVerdict as Verdict,
} from "@langwatch/scenario-contract";

import {
  CONSOLE_COLORS,
  STATUS_DISPLAY_TEXT_MAP,
} from "../../../model/simulation-console/constants.ts";

interface StatusDisplayProps {
  status?: ScenarioRunStatus;
  verdict?: Verdict;
}

const STATUS_COLOR_MAP: Record<ScenarioRunStatus, Tokens["colors"]> = {
  [ScenarioRunStatus.SUCCESS]: "terminal.green",
  [ScenarioRunStatus.FAILED]: "terminal.red",
  [ScenarioRunStatus.ERROR]: "terminal.red",
  [ScenarioRunStatus.CANCELLED]: "terminal.red",
  [ScenarioRunStatus.IN_PROGRESS]: "terminal.yellow",
  [ScenarioRunStatus.PENDING]: "terminal.yellow",
  [ScenarioRunStatus.STALLED]: "terminal.yellow",
  [ScenarioRunStatus.QUEUED]: "terminal.blue",
  [ScenarioRunStatus.RUNNING]: "terminal.yellow",
  [ScenarioRunStatus.PENDING_EVALUATION]: "terminal.yellow",
};

export function StatusDisplay({ status, verdict }: StatusDisplayProps) {
  const getStatusColor = () => {
    if (verdict === Verdict.SUCCESS) return CONSOLE_COLORS.successColor;
    if (verdict === Verdict.FAILURE) return CONSOLE_COLORS.failureColor;
    if (verdict === Verdict.INCONCLUSIVE) return CONSOLE_COLORS.warningColor;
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
      <Text color="terminal.faint">Status:</Text>
      <Text color={getStatusColor()} fontWeight="bold">
        {getStatusText()}
      </Text>
    </HStack>
  );
}
