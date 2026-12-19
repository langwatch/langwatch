/**
 * The editor's "Test it" column: the traces of the last 7 days the query matches, each run on its
 * own or all at once with the unsaved evaluation; read each verdict, and open a judged trace to
 * see the variables it was handed and why. Nothing is reported (ADR-244).
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import {
  Alert,
  Badge,
  Box,
  Button,
  HStack,
  Skeleton,
  Spinner,
  Tabs,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import type {
  OnlineEvaluationTestResult,
  OnlineEvaluationTestTrace,
} from "@langwatch/evaluation-contract";
import { Play } from "lucide-react";
import { useState } from "react";

import type { RowRun, TestRun } from "../../behavior/use-online-evaluation-test.ts";
import { testRowLinesOf } from "../../model/online-evaluation-test-row.ts";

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

function variableText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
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
      paddingX={3}
      paddingBottom={3}
      paddingTop={1}
      data-testid={`test-detail-${trace.traceId}`}
    >
      <VStack
        align="stretch"
        gap={1.5}
        borderWidth="1px"
        borderRadius="md"
        bg="bg.panel"
        paddingX={3}
        paddingY={2}
      >
        {Object.entries(trace.variables).map(([name, value]) => (
          <VStack key={name} align="stretch" gap={0.5}>
            <Text textStyle="2xs" fontFamily="mono" fontWeight="semibold" color="orange.fg">
              {`{{${name}}}`}
            </Text>
            <Box
              as="pre"
              textStyle="xs"
              fontFamily="mono"
              whiteSpace="pre-wrap"
              wordBreak="break-word"
              maxHeight="160px"
              overflowY="auto"
              borderLeftWidth="2px"
              borderColor="orange.solid"
              bg="orange.solid/8"
              borderRightRadius="sm"
              paddingX={2}
              paddingY={1}
            >
              {variableText(value)}
            </Box>
          </VStack>
        ))}
      </VStack>
      {trace.details && (
        <Text textStyle="xs" color="fg.muted" whiteSpace="pre-wrap">
          <Text as="span" fontWeight="semibold" color="fg">
            Why:{" "}
          </Text>
          {trace.details}
        </Text>
      )}
      <Text textStyle="2xs" color="fg.subtle">
        Trace {trace.traceId}
        {canViewCost && trace.costUsd !== null ? ` · ${USD.format(trace.costUsd)}` : ""}
      </Text>
    </VStack>
  );
}

/** One listed trace: what it was run on, and its verdict once judged. */
type ListedTrace = Readonly<{
  traceId: string;
  conversationId?: string;
  variables: Readonly<Record<string, unknown>>;
  judged: OnlineEvaluationTestTrace | undefined;
  row: RowRun | undefined;
}>;

function RowEnd({
  trace,
  reading,
  canRun,
  onRun,
}: {
  trace: ListedTrace;
  reading: VerdictReading;
  canRun: boolean;
  onRun: () => void;
}) {
  if (trace.judged) {
    const verdict = verdictOf({ trace: trace.judged, reading });
    return (
      <Badge colorPalette={TONE_PALETTE[verdict.tone]} data-testid="test-verdict">
        {verdict.text}
      </Badge>
    );
  }
  if (trace.row?.status === "running") {
    return <Spinner size="xs" color="fg.muted" data-testid={`test-running-${trace.traceId}`} />;
  }
  if (trace.row?.status === "gone") {
    return (
      <Text textStyle="2xs" color="fg.muted" data-testid={`test-gone-${trace.traceId}`}>
        No longer matches the query
      </Text>
    );
  }
  return (
    <HStack gap={2}>
      {trace.row?.status === "failed" && (
        <Text textStyle="2xs" color="fg.error">
          {failureWords(trace.row.error)}
        </Text>
      )}
      <Button
        size="xs"
        variant="ghost"
        disabled={!canRun}
        onClick={onRun}
        data-testid={`test-run-${trace.traceId}`}
      >
        <Play size={12} /> Run
      </Button>
    </HStack>
  );
}

function TraceRows({
  traces,
  reading,
  canViewCost,
  canRun,
  onRunOne,
}: {
  traces: readonly ListedTrace[];
  reading: VerdictReading;
  canViewCost: boolean;
  canRun: boolean;
  onRunOne: (row: ListedRow) => void;
}) {
  const [openId, setOpenId] = useState<string | undefined>(undefined);
  return (
    <VStack
      align="stretch"
      gap={0}
      borderWidth="1px"
      borderRadius="lg"
      bg="bg.panel"
      overflow="hidden"
      data-testid="test-rows"
    >
      {traces.map((trace) => {
        const lines = testRowLinesOf(trace);
        const isOpen = openId === trace.traceId && !!trace.judged;
        const fails = !!trace.judged && verdictOf({ trace: trace.judged, reading }).tone === "bad";
        return (
          <Box
            key={trace.traceId}
            borderBottomWidth="1px"
            borderColor="border.muted"
            _last={{ borderBottomWidth: 0 }}
            bg={isOpen && fails ? "red.subtle/40" : undefined}
          >
            <HStack gap={2} paddingRight={2}>
              <Box
                as={trace.judged ? "button" : "div"}
                flex={1}
                minWidth={0}
                textAlign="left"
                paddingLeft={3}
                paddingY={1.5}
                cursor={trace.judged ? "pointer" : "default"}
                aria-expanded={trace.judged ? isOpen : undefined}
                onClick={() => {
                  if (trace.judged) setOpenId(isOpen ? undefined : trace.traceId);
                }}
                data-testid={`test-row-${trace.traceId}`}
              >
                <Text textStyle="sm" fontWeight="medium" truncate lineHeight="1.35">
                  {lines.title}
                </Text>
                {lines.subtitle !== undefined && (
                  <Text textStyle="xs" color="fg.muted" truncate lineHeight="1.35">
                    {lines.subtitle}
                  </Text>
                )}
              </Box>
              <RowEnd
                trace={trace}
                reading={reading}
                canRun={canRun}
                onRun={() =>
                  onRunOne({
                    traceId: trace.traceId,
                    ...(trace.conversationId === undefined
                      ? {}
                      : { conversationId: trace.conversationId }),
                  })
                }
              />
            </HStack>
            {isOpen && trace.judged && (
              <TraceDetail trace={trace.judged} canViewCost={canViewCost} />
            )}
          </Box>
        );
      })}
    </VStack>
  );
}

/** Whether a trace run on its own had a call still running when its test stopped. */
function hasLateRowCosts(rows: Readonly<Record<string, RowRun>>): boolean {
  return Object.values(rows).some((row) => row.status === "done" && row.hasLateCosts);
}

/** The traces the panel lists: a finished run's, else the query's matches with any single runs. */
function listedTraces({
  result,
  listed,
  rows,
}: {
  result: OnlineEvaluationTestResult | undefined;
  listed: TestPreview;
  rows: Readonly<Record<string, RowRun>>;
}): ListedTrace[] {
  if (result) {
    // A run answers by trace; the listed row still names the conversation the trace ends.
    const conversations = new Map(
      listed.status === "ready"
        ? listed.traces.map((trace) => [trace.traceId, trace.conversationId] as const)
        : [],
    );
    return result.traces.map((trace) => ({
      ...trace,
      conversationId: conversations.get(trace.traceId),
      judged: trace,
      row: undefined,
    }));
  }
  if (listed.status !== "ready") return [];
  return listed.traces.map((trace) => {
    const row = rows[trace.traceId];
    const judged = row?.status === "done" ? row.trace : undefined;
    // A judged row shows what it was run on, which may differ from the list if the trace changed.
    return { ...trace, ...(judged ? { variables: judged.variables } : {}), judged, row };
  });
}

function Placeholder({ testId }: { testId: string }) {
  return (
    <VStack align="stretch" gap={1.5} data-testid={testId}>
      {Array.from({ length: 3 }, (_unused, index) => (
        <Skeleton key={index} height="40px" borderRadius="md" />
      ))}
    </VStack>
  );
}

function YourTraces({
  run,
  rows,
  preview: listed,
  blockedReason,
  onRun,
  onRunOne,
  reading,
  canViewCost,
  windowLine,
}: TestItPanelProps) {
  const result = run.status === "done" ? run.result : undefined;
  const summary = result ? summaryOf({ traces: result.traces, reading }) : "";
  const traces = listedTraces({ result, listed, rows });
  const isRunning = run.status === "running";
  const hasNoMatch = result
    ? result.traces.length === 0
    : run.status === "idle" && listed.status === "ready" && listed.traces.length === 0;
  return (
    <VStack align="stretch" gap={2.5}>
      <HStack justify="space-between" gap={2} minHeight="32px">
        <Text textStyle="xs" color="fg.muted">
          {windowLine}
        </Text>
        <HStack gap={3}>
          {result && result.traces.length > 0 && (
            <Text textStyle="xs" color="fg.muted" data-testid="test-summary">
              {summary} · {costText({ costUsd: result.totalCostUsd, canViewCost })}
            </Text>
          )}
          <Button
            size="xs"
            variant="outline"
            bg="bg.panel"
            onClick={onRun}
            loading={isRunning}
            disabled={!!blockedReason}
            data-testid="run-test"
          >
            <Play size={12} /> Run all
          </Button>
        </HStack>
      </HStack>
      {blockedReason && (
        <Text textStyle="xs" color="fg.muted" data-testid="test-blocked">
          {blockedReason}
        </Text>
      )}
      {isRunning && <Placeholder testId="test-running" />}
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
      {run.status === "idle" && listed.status === "loading" && (
        <Placeholder testId="test-preview-loading" />
      )}
      {run.status === "idle" && listed.status === "failed" && (
        <Alert.Root status="error" size="sm" data-testid="test-preview-failed">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>Couldn't list the traces the query matches.</Alert.Title>
          </Alert.Content>
          <Button size="xs" variant="outline" onClick={listed.retry}>
            Retry
          </Button>
        </Alert.Root>
      )}
      {run.status === "idle" && !blockedReason && listed.status === "idle" && (
        <Text textStyle="xs" color="fg.muted" data-testid="test-idle">
          {reading.isDeterministic
            ? "Read the result of traces the query matched from its column. Nothing is reported and no model is called."
            : "Run the judge on traces the query matched. Nothing is reported; each call is billed as a test."}
        </Text>
      )}
      {hasNoMatch && (
        <Text textStyle="xs" color="fg.muted" data-testid="test-empty">
          No trace of the last 7 days matches the query.
        </Text>
      )}
      {!isRunning && traces.length > 0 && (
        <TraceRows
          traces={traces}
          reading={reading}
          canViewCost={canViewCost}
          canRun={!blockedReason}
          onRunOne={onRunOne}
        />
      )}
      {result?.hasMore && (
        <Text textStyle="xs" color="fg.muted" data-testid="test-has-more">
          More traces matched; the test ran on {result.traces.length}.
        </Text>
      )}
      {(result?.hasLateCosts ?? hasLateRowCosts(rows)) && (
        <Text textStyle="xs" color="fg.muted">
          A call still running when the test stopped may add to this cost.
        </Text>
      )}
    </VStack>
  );
}

/** A listed trace run on its own, with the conversation it ends at conversation level. */
export type ListedRow = Readonly<{ traceId: string; conversationId?: string }>;

/** The query's matches before a run: not asked for yet, being read, or read. */
export type TestPreview =
  | Readonly<{ status: "idle" }>
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "failed"; retry: () => void }>
  | Readonly<{
      status: "ready";
      traces: readonly Readonly<{
        traceId: string;
        conversationId?: string;
        variables: Record<string, unknown>;
      }>[];
    }>;

type TestItPanelProps = Readonly<{
  /** What the panel reads, such as "Last 7 days, matching the filters". */
  windowLine: string;
  run: TestRun;
  /** Listed traces run on their own, by trace id. */
  rows: Readonly<Record<string, RowRun>>;
  preview: TestPreview;
  /** Whether the member holds `cost:view`; without it every cost reads as hidden. */
  canViewCost: boolean;
  blockedReason: string | undefined;
  onRun: () => void;
  onRunOne: (row: ListedRow) => void;
  reading: VerdictReading;
}>;

export function TestItPanel(props: TestItPanelProps) {
  return (
    <VStack align="stretch" gap={2} data-testid="test-it">
      <HStack gap={2} minHeight="28px">
        <Play size={14} aria-hidden />
        <Text as="h2" textStyle="sm" fontWeight="semibold">
          Test it
        </Text>
      </HStack>
      <Tabs.Root defaultValue="traces" size="sm" variant="line" colorPalette="orange">
        <Tabs.List>
          <Tabs.Trigger value="traces">Your traces</Tabs.Trigger>
          <Tabs.Trigger value="backtest" disabled>
            Backtest
          </Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="traces" paddingTop={3}>
          <YourTraces {...props} />
        </Tabs.Content>
      </Tabs.Root>
    </VStack>
  );
}
