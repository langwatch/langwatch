/**
 * What the last run of a scenario said, in one line: "Passed (3/3)". The verdict's own dot
 * replaces an icon, so a column of rows reads as coloured text. Met-every-criterion-but-
 * failed-required reads "Failed"; hover names it. A queued run reads as a still clock.
 */
import { Badge, Box, HStack, Icon, Spinner, Text } from "@langwatch/design-system/primitives";
import { ScenarioRunStatus } from "@langwatch/scenario-contract";
import { Clock } from "lucide-react";

import {
  failedRequiredEvaluatorName,
  type RunEvaluation,
} from "../../../../model/agent-testing/results/evaluation-summaries.ts";
import { SCENARIO_RUN_STATUS_CONFIG } from "../../../../model/scenario-run-status-config.ts";
import {
  formatRunStatusLabel,
  isUngradedRun,
} from "../../../../model/suite/format-run-status-label.ts";

export type LastResultCriteria = {
  metCriteria: string[];
  unmetCriteria: string[];
  /** The evaluators that ran on the scenario, when any did. */
  evaluations?: RunEvaluation[] | null;
};

export type LastResultLabelProps = {
  /** The status of the last run, or nothing when the case never ran. */
  status?: ScenarioRunStatus | null;
  /** The criteria the judge read, which give the "(3/3)" count. */
  results?: LastResultCriteria | null;
  /** What a case that never ran says. */
  notRunLabel?: string;
};

export function LastResultLabel({
  status,
  results,
  notRunLabel = "Not run",
}: LastResultLabelProps) {
  if (!status) {
    return (
      <Badge size="xs" variant="subtle" colorPalette="gray">
        {notRunLabel}
      </Badge>
    );
  }

  const config = SCENARIO_RUN_STATUS_CONFIG[status];
  const label = formatRunStatusLabel({ status, results });
  const color = isUngradedRun({ status, results }) ? "fg.muted" : config.fgColor;
  const failedEvaluator = results?.evaluations
    ? failedRequiredEvaluatorName(results.evaluations)
    : null;
  const title = failedEvaluator ? `Failed · ${failedEvaluator}` : undefined;

  if (status === ScenarioRunStatus.QUEUED) {
    return (
      <HStack gap={1.5} whiteSpace="nowrap">
        <Icon
          as={Clock}
          boxSize="12px"
          color={config.fgColor}
          flexShrink={0}
          data-testid="run-status-queued-icon"
        />
        <Text textStyle="caption" fontWeight="medium" color="fg.muted">
          {label}
        </Text>
      </HStack>
    );
  }

  if (!config.isComplete) {
    return (
      <HStack gap={1.5}>
        <Spinner size="xs" color={config.fgColor} data-testid="run-status-spinner" />
        <Text textStyle="caption" fontWeight="medium" color={config.fgColor}>
          {label}
        </Text>
      </HStack>
    );
  }

  return (
    <HStack gap={1.5} whiteSpace="nowrap" title={title}>
      <Box width="8px" height="8px" borderRadius="full" background={color} flexShrink={0} />
      <Text textStyle="caption" fontWeight="semibold" color={color}>
        {label}
      </Text>
    </HStack>
  );
}
