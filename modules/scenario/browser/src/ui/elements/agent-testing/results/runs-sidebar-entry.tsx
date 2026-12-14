/**
 * @see specs/features/agent-testing/results-tabs.feature
 * @see specs/features/agent-testing/comparison-mode.feature
 * @see specs/suites/run-notes.feature
 */

import {
  Box,
  HStack,
  Spinner,
  Text,
  VisuallyHidden,
  VStack,
} from "@langwatch/design-system/primitives";

import { runOutcome, STOPPED_RUN_LABEL } from "../../../../model/suite/run-history-transforms.ts";
import { passRateColor } from "../shared/pass-rate-color.ts";
import { PassRateText } from "../shared/pass-rate-text.tsx";

/** How one target of a comparison did, and the colour it reads in. */
export type SidebarTargetRate = {
  key: string;
  color: string;
  /** What the target is called, which is what a screen reader reads. */
  label: string;
  passRate: number | null;
};

export type RunsSidebarEntryProps = {
  title: string;
  note: string | null;
  timeAgo: string;
  passRate: number | null;
  passedCount: number | null;
  /** Runs cancelled before they were judged: left out of the rate, and named beside it. */
  cancelledCount?: number;
  /**
   * One rate per target, on a run against more than one. Such a run reads
   * the rates side by side and no rate of the whole.
   */
  targetRates?: SidebarTargetRate[];
  isSelected: boolean;
  isPending?: boolean;
  /** True while the run still has cases to judge. */
  isRunning?: boolean;
  /** How far a running run has got, for its "3/8 judged" line. */
  judgedCount?: number | null;
  totalCount?: number | null;
  onClick?: () => void;
  testId: string;
};

/**
 * How a comparison went: one rate per target, "62% vs 81% · 2 targets".
 */
function ComparisonResult({
  targetRates,
  testId,
}: {
  targetRates: SidebarTargetRate[];
  testId: string;
}) {
  return (
    <HStack gap={1} flexWrap="wrap" data-testid={`${testId}-result`}>
      {targetRates.map((target, index) => (
        <HStack key={target.key} gap={1}>
          {index > 0 ? (
            <Text textStyle="micro" color="fg.muted">
              vs
            </Text>
          ) : null}
          <Box
            boxSize="6px"
            borderRadius="full"
            flexShrink={0}
            backgroundColor={target.color}
            data-testid={`${testId}-target-dot-${target.key}`}
          />
          <VisuallyHidden>{`${target.label}: `}</VisuallyHidden>
          <PassRateText passRate={target.passRate} textStyle="micro" />
        </HStack>
      ))}
      <Text textStyle="micro" color="fg.muted">
        · {targetRates.length} targets
      </Text>
    </HStack>
  );
}

/** One line, with the whole note on hover, so a long note never grows the entry. */
function EntryNote({ note, testId }: Pick<RunsSidebarEntryProps, "note" | "testId">) {
  if (!note) return null;

  return (
    <Text textStyle="micro" color="fg.muted" truncate title={note} data-testid={`${testId}-note`}>
      {note}
    </Text>
  );
}

/**
 * How the run went: the dot and the percentage beside it.
 */
function EntryResult({
  passRate,
  passedCount,
  cancelledCount = 0,
  targetRates,
  isRunning,
  judgedCount,
  totalCount,
  testId,
}: Pick<
  RunsSidebarEntryProps,
  | "passRate"
  | "passedCount"
  | "cancelledCount"
  | "targetRates"
  | "isRunning"
  | "judgedCount"
  | "totalCount"
  | "testId"
>) {
  if (isRunning && typeof totalCount === "number") {
    return (
      <Text textStyle="micro" color="fg.muted" data-testid={`${testId}-result`}>
        {judgedCount ?? 0}/{totalCount} judged
      </Text>
    );
  }

  if (targetRates && targetRates.length > 1) {
    return <ComparisonResult targetRates={targetRates} testId={testId} />;
  }

  if (runOutcome({ passRate, cancelledCount }).kind === "stopped") {
    return (
      <Text textStyle="micro" color="fg.muted" data-testid={`${testId}-result`}>
        {STOPPED_RUN_LABEL}
      </Text>
    );
  }

  if (passRate === null && passedCount === null) return null;

  return (
    <HStack gap={1} data-testid={`${testId}-result`}>
      <Box
        boxSize="6px"
        borderRadius="full"
        flexShrink={0}
        backgroundColor={passRateColor(passRate)}
        data-testid={`${testId}-result-dot`}
      />
      <PassRateText passRate={passRate} textStyle="micro" />
      {passedCount !== null ? (
        <Text textStyle="micro" color="fg.muted">
          · {passedCount} passed
        </Text>
      ) : null}
      {cancelledCount > 0 ? (
        <Text textStyle="micro" color="fg.muted">
          · {cancelledCount} cancelled
        </Text>
      ) : null}
    </HStack>
  );
}

/** The name line, which carries no result colour of its own. */
function EntryTitleLine({
  title,
  timeAgo,
  isPending,
  isRunning,
  testId,
}: Pick<RunsSidebarEntryProps, "title" | "timeAgo" | "isPending" | "isRunning" | "testId">) {
  return (
    <HStack gap={1.5} width="full" data-testid={`${testId}-title`}>
      {isPending || isRunning ? <Spinner size="xs" boxSize="11px" /> : null}
      <Text textStyle="caption" fontWeight="semibold" truncate>
        {title}
      </Text>
      <Box flex={1} />
      <Text textStyle="micro" color="fg.muted" whiteSpace="nowrap">
        {timeAgo}
      </Text>
    </HStack>
  );
}

export function RunsSidebarEntry({
  title,
  note,
  timeAgo,
  passRate,
  passedCount,
  cancelledCount,
  targetRates,
  isSelected,
  isPending,
  isRunning,
  judgedCount,
  totalCount,
  onClick,
  testId,
}: RunsSidebarEntryProps) {
  return (
    <VStack
      as="button"
      align="stretch"
      gap={0.5}
      width="full"
      paddingX={3}
      paddingY={2}
      borderRadius="lg"
      textAlign="left"
      cursor={onClick ? "pointer" : "default"}
      background={isSelected ? "bg.muted" : undefined}
      _hover={onClick ? { background: "bg.muted/60" } : undefined}
      onClick={onClick}
      aria-current={isSelected ? "true" : undefined}
      data-testid={testId}
      data-selected={isSelected ? "true" : undefined}
    >
      <EntryTitleLine
        title={title}
        timeAgo={timeAgo}
        isPending={isPending}
        isRunning={isRunning}
        testId={testId}
      />
      <EntryNote note={note} testId={testId} />
      <EntryResult
        passRate={passRate}
        passedCount={passedCount}
        cancelledCount={cancelledCount}
        targetRates={targetRates}
        isRunning={isRunning}
        judgedCount={judgedCount}
        totalCount={totalCount}
        testId={testId}
      />
    </VStack>
  );
}
