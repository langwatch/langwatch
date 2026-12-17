import { EmptyValue } from "@langwatch/design-system/empty-value";
import { Box, HStack, Skeleton, Text, VStack } from "@langwatch/design-system/primitives";
import type { ReactNode } from "react";

import {
  formatMetricValue,
  metricNoun,
  type ChangeInWords,
} from "../../../model/experiments/experiment-list-format.ts";
import { type ResultHeadline } from "../../../model/experiments/experiment-list-metrics.ts";
import type { ResultState } from "../../../model/experiments/experiment-list-row-view.ts";
import { plural } from "../../../model/experiments/plural.ts";
import { ChangeChip } from "./change-chip.tsx";
import { RunSparkline } from "./run-sparkline.tsx";

const NO_HEADLINE_TEXT = {
  waiting: "Waiting for the first results",
  "no-evaluators": "No evaluators in this experiment's runs",
  "no-numeric": "No numeric results",
  "no-result": "No result yet",
} as const;

/**
 * The row's headline: the primary metric's value and what it is, the metric control, and for
 * a multi-run experiment how it moved and the run history. The same cell open or closed.
 */
export function ExperimentResultCell({
  headline,
  control,
  change,
  targets,
  sparkline,
  state,
  changePending = false,
}: {
  headline: ResultHeadline | undefined;
  /** The primary-metric control, or its plain-text stand-in while the runs load. */
  control: ReactNode;
  change: ChangeInWords | undefined;
  /** Targets in the run when there is more than one. */
  targets: number | undefined;
  sparkline: number[];
  /** What to say when there is no headline: waiting for the runs, none ran, or nothing scored. */
  state: ResultState;
  /** The runs on their way will add the change line: its height is kept, so the row never jumps. */
  changePending?: boolean;
}) {
  if (!headline) {
    if (state === "loading") return <Skeleton height="16px" width="96px" />;
    if (state === "no-runs") return <EmptyValue label="No runs yet" />;
    return (
      <Text textStyle="caption" color="fg.muted">
        {NO_HEADLINE_TEXT[state]}
      </Text>
    );
  }
  const { metric, value, note } = headline;
  const against = change ? `vs run #${change.against}` : undefined;
  const sub = [...(note ? [note] : []), ...(targets ? [`avg of ${targets} targets`] : [])];
  const whole = [...(against ? [against] : []), ...sub].join(" · ");
  return (
    <VStack align="start" gap={1} minWidth={0}>
      <HStack gap={3} width="full" minWidth={0}>
        <HStack gap={1.5} align="baseline" minWidth={0} flex={1}>
          <Text
            textStyle="sectionTitle"
            color={targets ? "fg.muted" : "fg"}
            flexShrink={0}
            fontVariantNumeric="tabular-nums"
          >
            {formatMetricValue({ metric, value })}
          </Text>
          <Text textStyle="caption" color="fg.muted" lineClamp={1}>
            {metricNoun(metric)}
          </Text>
        </HStack>
        {sparkline.length > 0 && (
          // a narrow column keeps the number and its name; the opened row has the history
          <Box hideBelow="xl" flexShrink={0}>
            <RunSparkline
              values={sparkline}
              label={`${metricNoun(metric)} across ${plural({ count: sparkline.length, noun: "scored run" })}`}
            />
          </Box>
        )}
      </HStack>
      {control}
      {(change || sub.length > 0) && (
        <HStack
          gap={1}
          textStyle="caption"
          color="fg.muted"
          minWidth={0}
          maxWidth="full"
          title={targets ? `${whole} (all targets of the run together)` : whole}
        >
          {change && <ChangeChip change={change} />}
          {/* a narrow column keeps the run compared with; the rest is in the title */}
          {against && (
            <Text as="span" flexShrink={0} whiteSpace="nowrap">
              {against}
            </Text>
          )}
          {sub.length > 0 && (
            <Text as="span" lineClamp={1} hideBelow={against ? "xl" : undefined}>
              {against && "· "}
              {sub.join(" · ")}
            </Text>
          )}
        </HStack>
      )}
      {changePending && !change && sub.length === 0 && (
        <Box height="20px" display="flex" alignItems="center">
          <Skeleton height="12px" width="120px" />
        </Box>
      )}
    </VStack>
  );
}
