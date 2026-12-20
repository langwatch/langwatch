/**
 * Links from an online evaluation's results to the traces behind them: every judged trace in the
 * window, and only the failed ones when any failed.
 * Spec: modules/monitor/specs/online-evaluation-results-screens.feature.
 */

import { HStack, Text } from "@langwatch/design-system/primitives";
import type { OnlineEvaluationResults } from "@langwatch/evaluation-contract";

import type { ResultTracesHrefOf } from "../../model/online-evaluation-drilldown.ts";
import { formatCount } from "../../model/online-evaluation-results-words.ts";
import { MonitorLink } from "./monitor-link.tsx";

export function ResultTracesLinks({
  results,
  tracesHrefOf,
  showsFailed,
}: {
  results: OnlineEvaluationResults;
  tracesHrefOf: ResultTracesHrefOf;
  /** False for a deterministic evaluation, whose verdicts read as matches, not failures. */
  showsFailed: boolean;
}) {
  const { start, end } = results.window;
  const failed = results.totals.passCount - results.totals.passed;
  return (
    <HStack gap={4} flexShrink={0}>
      {showsFailed && failed > 0 && (
        <MonitorLink
          href={tracesHrefOf({ start, end, verdict: "fail" })}
          data-testid="results-failed-traces-link"
        >
          <Text as="span" textStyle="sm" color="fg.error">
            {`View ${formatCount(failed)} failed`}
          </Text>
        </MonitorLink>
      )}
      <MonitorLink href={tracesHrefOf({ start, end })} data-testid="results-traces-link">
        <Text as="span" textStyle="sm" color="fg.link">
          View traces
        </Text>
      </MonitorLink>
    </HStack>
  );
}

/** "View traces" under one group of failure reasons, narrowed to that verdict. */
export function ReasonTracesLink({ href }: { href: string }) {
  return (
    <MonitorLink href={href} data-testid="results-failure-reasons-traces-link">
      <Text as="span" textStyle="xs" color="fg.link">
        View traces
      </Text>
    </MonitorLink>
  );
}
