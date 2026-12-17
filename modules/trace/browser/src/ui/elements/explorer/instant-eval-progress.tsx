/**
 * A determinate bar over the table while a run judges the query's rows: it
 * reads the run's counters, and Stop asks the run to cancel.
 * @see specs/traces-v2/instant-eval-search.feature
 */

import { Box, Button, HStack, Progress, Text } from "@langwatch/design-system/primitives";
import { Square } from "lucide-react";

import type { InstantEvalRunPhase } from "../../../features/instant-eval/behavior/instant-eval-run.store.ts";

/** The phases the bar is shown in: every one before the run has settled. */
type InstantEvalBarPhase = Exclude<InstantEvalRunPhase, "settled" | "failed">;

interface InstantEvalProgressBarProps {
  /** Rows judged so far. */
  judged: number;
  /** Rows the run will judge, or null while it is still counting them. */
  total: number | null;
  matched: number;
  /** The question, so the bar says what is being judged. */
  question: string;
  phase: InstantEvalBarPhase;
  onStop: () => void;
}

/** The bar's own words: what has been judged, what matched, and the stop. */
export function instantEvalProgressCopy({
  judged,
  total,
  matched,
  phase = "judging",
}: {
  judged: number;
  total: number | null;
  matched: number;
  phase?: InstantEvalBarPhase;
}): string {
  const totalText = total === null ? "…" : total.toLocaleString();
  const counters = `${judged.toLocaleString()} / ${totalText} · ${matched.toLocaleString()} matched`;
  if (phase === "judging") return `Judging ${counters}`;
  // A stop waits for the classifications already in flight, and an ended run
  // for its last verdicts: both say so, with counters that still move.
  return phase === "stopping" ? `Stopping ${counters}` : `Reading the last verdicts ${counters}`;
}

/** Where the bar sits, 0 to 100. Null while the run is still counting. */
export function instantEvalProgressPercent({
  judged,
  total,
}: {
  judged: number;
  total: number | null;
}): number | null {
  if (total === null || total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((judged / total) * 100)));
}

export function InstantEvalProgressBar({
  judged,
  total,
  matched,
  question,
  phase,
  onStop,
}: InstantEvalProgressBarProps) {
  const percent = instantEvalProgressPercent({ judged, total });

  return (
    <Box
      as="output"
      aria-label="Instant Eval progress"
      data-testid="instant-eval-progress"
      position="absolute"
      top={0}
      left={0}
      right={0}
      zIndex={3}
      paddingX={3}
      paddingY={2}
      bg="bg.panel"
      borderBottomWidth="1px"
      borderColor="border.muted"
      boxShadow="sm"
    >
      <HStack justify="space-between" gap={3} marginBottom={1.5}>
        <HStack gap={2} rowGap={0.5} minWidth={0} flexWrap="wrap">
          <Text
            textStyle="sm"
            color="fg"
            fontVariantNumeric="tabular-nums"
            whiteSpace="nowrap"
            flexShrink={0}
          >
            {instantEvalProgressCopy({ judged, total, matched, phase })}
          </Text>
          <Text
            textStyle="xs"
            color="fg.muted"
            truncate
            title={question}
            flex="1 1 10rem"
            minWidth={0}
          >
            {question}
          </Text>
        </HStack>
        <Button
          variant="ghost"
          size="xs"
          onClick={onStop}
          disabled={phase !== "judging"}
          aria-label="Stop judging"
        >
          <Square size={12} />
          Stop
        </Button>
      </HStack>
      <Progress.Root
        value={percent}
        min={0}
        max={100}
        colorPalette="orange"
        size="xs"
        aria-label="Rows judged"
      >
        <Progress.Track>
          <Progress.Range css={{ transition: "width 0.5s ease-in-out" }} />
        </Progress.Track>
      </Progress.Root>
    </Box>
  );
}
