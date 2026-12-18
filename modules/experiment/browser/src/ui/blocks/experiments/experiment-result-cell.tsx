import { Box, HStack, Skeleton, Text, VStack } from "@langwatch/design-system/primitives";
import type { ReactNode } from "react";

import {
  formatMetricValue,
  metricNoun,
  type ChangeInWords,
} from "../../../model/experiments/experiment-list-format.ts";
import { type ResultHeadline } from "../../../model/experiments/experiment-list-metrics.ts";
import type { ResultState } from "../../../model/experiments/experiment-list-row-view.ts";
import { CentredEmpty } from "./centred-empty.tsx";
import { ChangeChip } from "./change-chip.tsx";

const NO_HEADLINE_TEXT = {
  waiting: "Waiting for the first results",
  "no-evaluators": "No evaluators in this experiment's runs",
  "no-numeric": "No numeric results",
  "no-result": "No result yet",
} as const;

/**
 * The row's headline on two lines: the primary metric's value, what it is and how it moved; then
 * the metric control, the run it is compared with and how many targets it pools.
 */
export function ExperimentResultCell({
  headline,
  control,
  change,
  targets,
  state,
  changePending = false,
}: {
  headline: ResultHeadline | undefined;
  /** The primary-metric control, or its plain-text stand-in while the runs load. */
  control: ReactNode;
  change: ChangeInWords | undefined;
  /** Targets in the run when there is more than one. */
  targets: number | undefined;
  /** What to say when there is no headline: waiting for the runs, none ran, or nothing scored. */
  state: ResultState;
  /** The runs on their way will add the change: its room is kept, so the row never jumps. */
  changePending?: boolean;
}) {
  if (!headline) {
    if (state === "loading") return <Skeleton height="16px" width="96px" />;
    if (state === "no-runs") return <CentredEmpty label="No runs yet" />;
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
    <VStack align="start" gap={0.5} minWidth={0}>
      <HStack gap={1.5} minWidth={0} maxWidth="full">
        <Text
          textStyle="body"
          fontWeight="semibold"
          color={targets ? "fg.muted" : "fg"}
          flexShrink={0}
          fontVariantNumeric="tabular-nums"
        >
          {formatMetricValue({ metric, value })}
        </Text>
        <Text textStyle="caption" color="fg.muted" lineClamp={1}>
          {metricNoun(metric)}
        </Text>
        {change && <ChangeChip change={change} />}
        {changePending && !change && <Skeleton height="12px" width="64px" flexShrink={0} />}
      </HStack>
      <HStack
        gap={1}
        textStyle="caption"
        color="fg.muted"
        minWidth={0}
        maxWidth="full"
        title={targets && whole ? `${whole} (all targets of the run together)` : whole || undefined}
      >
        <Box minWidth={0} flexShrink={1}>
          {control}
        </Box>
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
    </VStack>
  );
}
