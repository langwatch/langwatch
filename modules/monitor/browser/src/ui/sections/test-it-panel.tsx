import {
  Alert,
  Badge,
  Box,
  Button,
  HStack,
  Skeleton,
  Tabs,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
/**
 * The editor's "Test it" column: run the unsaved evaluation on a few traces its query matched in
 * the last 7 days, read each verdict, and open a trace to see the variables it was handed.
 * Nothing is reported (ADR-244).
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import type { OnlineEvaluationTestTrace } from "@langwatch/evaluation-contract";
import { Play } from "lucide-react";
import { useState } from "react";

import type { TestRun } from "../../behavior/use-online-evaluation-test.ts";
import { TEST_TRACE_LIMIT } from "../../model/online-evaluation-test-gate.ts";

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

/** A handled refusal's wire message is its code slug; the panel names the ones it can explain. */
function failureWords(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (message === "online_evaluation_test_unavailable") {
    return "Test it is not on for this project.";
  }
  if (message === "query_timeout") return "Reading the traces took too long. Try again.";
  return "Couldn't run the test.";
}

type Verdict = Readonly<{ text: string; tone: "good" | "bad" | "neutral" }>;

/** How the panel reads a verdict: the answers that fail, and whether the judge picks categories. */
export type VerdictReading = Readonly<{
  failOn: readonly string[];
  isCategory: boolean;
  /** Whether the result is a column of the query, read with no model call (ADR-247). */
  isDeterministic?: boolean;
}>;

/** The fails and, apart from them, the judge calls that errored: an error is no verdict. */
function summaryOf({
  traces,
  reading,
}: {
  traces: readonly OnlineEvaluationTestTrace[];
  reading: VerdictReading;
}): string {
  const errors = traces.filter((trace) => trace.status === "error").length;
  const fails = traces.filter(
    (trace) => trace.status !== "error" && verdictOf({ trace, reading }).tone === "bad",
  ).length;
  if (errors === 0) return `${fails} failed`;
  return `${fails} failed · ${errors} ${errors === 1 ? "error" : "errors"}`;
}

function verdictOf({
  trace,
  reading,
}: {
  trace: OnlineEvaluationTestTrace;
  reading: VerdictReading;
}): Verdict {
  if (trace.status === "error") return { text: "error", tone: "bad" };
  if (trace.status === "skipped") return { text: "skipped", tone: "neutral" };
  // A pass or fail judge names its verdict true or false; a category judge may name an answer so.
  const label = reading.isCategory || !isBooleanLabel(trace.label) ? trace.label : null;
  if (label !== null) {
    const fails =
      trace.passed === false || (trace.passed === null && reading.failOn.includes(label));
    return { text: label, tone: fails ? "bad" : "neutral" };
  }
  if (trace.passed !== null)
    return trace.passed ? { text: "pass", tone: "good" } : { text: "fail", tone: "bad" };
  if (trace.score !== null) return { text: String(trace.score), tone: "neutral" };
  return { text: "no result", tone: "neutral" };
}

function costText({
  costUsd,
  canViewCost,
}: {
  costUsd: number | null;
  canViewCost: boolean;
}): string {
  return canViewCost && costUsd !== null ? USD.format(costUsd) : "cost hidden";
}

function isBooleanLabel(label: string | null): boolean {
  return label === "true" || label === "false";
}

const TONE_PALETTE = { good: "green", bad: "red", neutral: "gray" } as const;

function preview(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return text.replace(/\s+/g, " ").trim();
}

function TraceDetail({
  trace,
  canViewCost,
}: {
  trace: OnlineEvaluationTestTrace;
  canViewCost: boolean;
}) {
  return (
    <VStack
      align="stretch"
      gap={2}
      padding={3}
      borderTopWidth="1px"
      bg="bg.subtle"
      data-testid={`test-detail-${trace.traceId}`}
    >
      {Object.entries(trace.variables).map(([name, value]) => (
        <VStack key={name} align="stretch" gap={1}>
          <Text textStyle="xs" fontFamily="mono" color="fg.muted">{`{{${name}}}`}</Text>
          <Box
            as="pre"
            textStyle="xs"
            whiteSpace="pre-wrap"
            wordBreak="break-word"
            maxHeight="160px"
            overflowY="auto"
            borderLeftWidth="2px"
            paddingLeft={2}
          >
            {typeof value === "string" ? value : JSON.stringify(value, null, 2)}
          </Box>
        </VStack>
      ))}
      {trace.details && (
        <VStack align="stretch" gap={1}>
          <Text textStyle="xs" color="fg.muted">
            Why
          </Text>
          <Text textStyle="sm" whiteSpace="pre-wrap">
            {trace.details}
          </Text>
        </VStack>
      )}
      <Text textStyle="xs" color="fg.muted">
        Trace {trace.traceId}
        {canViewCost && trace.costUsd !== null ? ` · ${USD.format(trace.costUsd)}` : ""}
      </Text>
    </VStack>
  );
}

function TraceRows({
  traces,
  reading,
  canViewCost,
}: {
  traces: readonly OnlineEvaluationTestTrace[];
  reading: VerdictReading;
  canViewCost: boolean;
}) {
  const [openId, setOpenId] = useState<string | undefined>(undefined);
  return (
    <VStack
      align="stretch"
      gap={0}
      borderWidth="1px"
      borderRadius="md"
      overflow="hidden"
      data-testid="test-rows"
    >
      {traces.map((trace) => {
        const verdict = verdictOf({ trace, reading });
        const first = Object.values(trace.variables)[0];
        const isOpen = openId === trace.traceId;
        return (
          <Box key={trace.traceId} borderBottomWidth="1px" _last={{ borderBottomWidth: 0 }}>
            <Button
              variant="ghost"
              width="full"
              height="auto"
              justifyContent="space-between"
              paddingY={2}
              borderRadius={0}
              aria-expanded={isOpen}
              onClick={() => setOpenId(isOpen ? undefined : trace.traceId)}
              data-testid={`test-row-${trace.traceId}`}
            >
              <Text textStyle="sm" truncate textAlign="left" flex={1} minWidth={0}>
                {preview(first) || trace.traceId}
              </Text>
              <Badge colorPalette={TONE_PALETTE[verdict.tone]} data-testid="test-verdict">
                {verdict.text}
              </Badge>
            </Button>
            {isOpen && <TraceDetail trace={trace} canViewCost={canViewCost} />}
          </Box>
        );
      })}
    </VStack>
  );
}

function YourTraces({
  run,
  blockedReason,
  onRun,
  reading,
  canViewCost,
}: {
  run: TestRun;
  canViewCost: boolean;
  blockedReason: string | undefined;
  onRun: () => void;
  reading: VerdictReading;
}) {
  const result = run.status === "done" ? run.result : undefined;
  const summary = result ? summaryOf({ traces: result.traces, reading }) : "";
  return (
    <VStack align="stretch" gap={3}>
      <HStack justify="space-between" gap={2}>
        <Text textStyle="sm" color="fg.muted">
          Last 7 days, matching the query
        </Text>
        <HStack gap={2}>
          {result && result.traces.length > 0 && (
            <Text textStyle="xs" color="fg.muted" data-testid="test-summary">
              {summary} · {costText({ costUsd: result.totalCostUsd, canViewCost })}
            </Text>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={onRun}
            loading={run.status === "running"}
            disabled={!!blockedReason}
            data-testid="run-test"
          >
            <Play size={14} /> Run on {TEST_TRACE_LIMIT} traces
          </Button>
        </HStack>
      </HStack>
      {blockedReason && (
        <Text textStyle="xs" color="fg.muted" data-testid="test-blocked">
          {blockedReason}
        </Text>
      )}
      {run.status === "idle" && !blockedReason && (
        <Text textStyle="sm" color="fg.muted" data-testid="test-idle">
          {reading.isDeterministic
            ? "Read the result of traces the query matched from its column. Nothing is reported and no model is called."
            : "Run the judge on traces the query matched. Nothing is reported; each call is billed as a test."}
        </Text>
      )}
      {run.status === "running" && (
        <VStack align="stretch" gap={2} data-testid="test-running">
          {Array.from({ length: 3 }, (_unused, index) => (
            <Skeleton key={index} height="36px" />
          ))}
        </VStack>
      )}
      {run.status === "failed" && (
        <Alert.Root status="error" size="sm" data-testid="test-failed">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{failureWords(run.error)}</Alert.Title>
          </Alert.Content>
          {!blockedReason && (
            <Button size="xs" variant="outline" onClick={onRun}>
              Retry
            </Button>
          )}
        </Alert.Root>
      )}
      {result && result.traces.length === 0 && (
        <Text textStyle="sm" color="fg.muted" data-testid="test-empty">
          No trace of the last 7 days matches the query.
        </Text>
      )}
      {result && result.traces.length > 0 && (
        <>
          <TraceRows traces={result.traces} reading={reading} canViewCost={canViewCost} />
          {result.hasMore && (
            <Text textStyle="xs" color="fg.muted" data-testid="test-has-more">
              More traces matched; the test ran on {result.traces.length}.
            </Text>
          )}
          {result.hasLateCosts && (
            <Text textStyle="xs" color="fg.muted">
              A call still running when the test stopped may add to this cost.
            </Text>
          )}
        </>
      )}
    </VStack>
  );
}

export function TestItPanel(props: {
  run: TestRun;
  /** Whether the member holds `cost:view`; without it every cost reads as hidden. */
  canViewCost: boolean;
  blockedReason: string | undefined;
  onRun: () => void;
  reading: VerdictReading;
}) {
  return (
    <VStack align="stretch" gap={3} data-testid="test-it">
      <HStack gap={2}>
        <Play size={14} aria-hidden />
        <Text as="h2" textStyle="md" fontWeight="semibold">
          Test it
        </Text>
      </HStack>
      <Tabs.Root defaultValue="traces" size="sm" variant="line">
        <Tabs.List>
          <Tabs.Trigger value="traces">Your traces</Tabs.Trigger>
          <Tabs.Trigger value="backtest" disabled>
            Backtest
            <Text as="span" textStyle="2xs" color="fg.muted">
              Soon
            </Text>
          </Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="traces">
          <YourTraces {...props} />
        </Tabs.Content>
      </Tabs.Root>
    </VStack>
  );
}
