/**
 * What a backtest's rows are drawn with, whether the pane or the worker judged them: a dataset
 * row, a trace's verdict beside the stored one, the All or Disagrees choice, and a notice.
 */
import {
  Alert,
  Badge,
  Box,
  Button,
  HStack,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import type { OnlineEvaluationStoredVerdict } from "@langwatch/evaluation-contract";
import type { ReactNode } from "react";

import {
  backtestVerdictToneOf,
  backtestVerdictWordsOf,
  changedFromWordsOf,
} from "../../model/online-evaluation-backtest.ts";

export type BacktestVerdict = OnlineEvaluationStoredVerdict & Readonly<{ agrees: boolean | null }>;

function VerdictBadge({ verdict }: { verdict: BacktestVerdict }) {
  return (
    <Badge
      colorPalette={backtestVerdictToneOf(verdict)}
      variant={verdict.agrees === false ? "outline" : "subtle"}
      flexShrink={0}
      data-testid="backtest-verdict"
    >
      {backtestVerdictWordsOf(verdict)}
    </Badge>
  );
}

/** The bordered list a backtest's rows sit in. */
export function BacktestRowList({ children }: { children: ReactNode }) {
  return (
    <VStack
      align="stretch"
      gap={0}
      borderWidth="1px"
      borderRadius="lg"
      bg="bg.panel"
      overflow="hidden"
      data-testid="backtest-rows"
    >
      {children}
    </VStack>
  );
}

export function DatasetVerdictRow({
  rowId,
  title,
  verdict,
}: {
  rowId: string;
  title: string;
  verdict: BacktestVerdict & Readonly<{ details: string | null; expected: string | null }>;
}) {
  return (
    <HStack
      gap={2}
      paddingX={3}
      paddingY={2}
      borderBottomWidth="1px"
      borderColor="border.muted"
      _last={{ borderBottomWidth: 0 }}
      data-testid={`backtest-row-${rowId}`}
    >
      <Box flex={1} minWidth={0}>
        <Text textStyle="sm" fontWeight="medium" truncate>
          {title}
        </Text>
        {verdict.status !== "processed" && verdict.details && (
          <Text textStyle="xs" color="fg.muted" truncate>
            {verdict.details}
          </Text>
        )}
      </Box>
      {verdict.expected !== null && (
        <Text textStyle="xs" color="fg.muted" flexShrink={0}>
          expected {verdict.expected}
        </Text>
      )}
      <VerdictBadge verdict={verdict} />
    </HStack>
  );
}

/** A trace's verdict, after the stored one struck through where it changed. */
export function TraceVerdict({
  verdict,
}: {
  verdict: BacktestVerdict & Readonly<{ previous: OnlineEvaluationStoredVerdict | null }>;
}) {
  const was = changedFromWordsOf(verdict);
  return (
    <HStack gap={1.5} flexShrink={0}>
      {was !== undefined && (
        <Text
          textStyle="xs"
          color="fg.muted"
          textDecoration="line-through"
          data-testid="backtest-was"
        >
          {was}
        </Text>
      )}
      <VerdictBadge verdict={verdict} />
    </HStack>
  );
}

/** Every row, or the ones that disagree; nothing when none does. */
export function DisagreesChoice({
  count,
  isOnly,
  onChange,
}: {
  count: number;
  isOnly: boolean;
  onChange: (isOnly: boolean) => void;
}) {
  if (count === 0) return null;
  return (
    <SegmentedControl
      size="xs"
      alignSelf="flex-start"
      aria-label="Which rows to show"
      items={[
        { value: "all", label: "All" },
        { value: "disagrees", label: `Disagrees ${count}` },
      ]}
      value={isOnly ? "disagrees" : "all"}
      onValueChange={({ value }) => onChange(value === "disagrees")}
      data-testid="backtest-show"
    />
  );
}

export function BacktestNotice({
  status,
  words,
  onRetry,
  testId,
}: {
  status: "error" | "warning";
  words: string;
  onRetry?: (() => void) | undefined;
  testId: string;
}) {
  return (
    <Alert.Root status={status} size="sm" data-testid={testId}>
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>{words}</Alert.Title>
      </Alert.Content>
      {onRetry && (
        <Button size="xs" variant="outline" onClick={onRetry}>
          Retry
        </Button>
      )}
    </Alert.Root>
  );
}
