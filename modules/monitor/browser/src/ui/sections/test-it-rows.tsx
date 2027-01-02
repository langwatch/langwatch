/**
 * The rows of "Your traces" in Test it, each drawn as the Trace Explorer draws a trace: run alone,
 * opened for its result, or disagreed with. Every state of a row keeps the same height.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { Lent } from "@langwatch/browser-host/lent";
import {
  Box,
  Button,
  HStack,
  Skeleton,
  Spinner,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import type { OnlineEvaluationTestTrace } from "@langwatch/evaluation-contract";
import { TraceListRowToken } from "@langwatch/trace-client";
import { ChevronDown, ChevronRight, ExternalLink, Play } from "lucide-react";
import { type ReactNode, useState } from "react";

import type { ListedRowInput, RowRun } from "../../behavior/use-online-evaluation-test.ts";
import { VERDICT_PALETTE, verdictOf, type VerdictReading } from "../../model/judge-verdict.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { testRowLinesOf, testRowReadingOf } from "../../model/online-evaluation-test-row.ts";
import { changedFromWordsOf } from "../../model/online-evaluation-test-verdicts.ts";
import { JudgedResult } from "../blocks/judged-result.tsx";
import { RunVerdictBadge } from "../elements/run-verdict-badge.tsx";

/** A trace's name, input and output, as the Trace Explorer draws them. */
const ROW_MIN_HEIGHT = "76px";

/** One listed trace: what it was run on, and its verdict once judged. */
export type ListedTrace = Readonly<{
  traceId: string;
  conversationId?: string;
  variables: Readonly<Record<string, unknown>>;
  judged: OnlineEvaluationTestTrace | undefined;
  row: RowRun | undefined;
}>;

/** How the member disagrees with a verdict; absent where there is nowhere to send it. */
export type Disagreeing = Readonly<{
  isDisagreed: (judged: OnlineEvaluationTestTrace) => boolean;
  onToggle: (judged: OnlineEvaluationTestTrace) => void;
  /** The row under which the member is asked why, and what asks it. */
  askedAt: string | undefined;
  ask: ReactNode;
}>;

/** A handled refusal's wire message is its code slug; the panel names the ones it can explain. */
export function testFailureWordsOf(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (message === "online_evaluation_test_unavailable") {
    return "Test it is not on for this project.";
  }
  if (message === "query_timeout") return "Reading the traces took too long. Try again.";
  return "Couldn't run the test.";
}

/** Opens the trace, or at conversation level the conversation, over the editor. */
function OpenTraceLink({ trace }: { trace: ListedTrace }) {
  const host = useMonitorHost();
  const isConversation = trace.conversationId !== undefined;
  return (
    <Button
      variant="plain"
      size="2xs"
      height="auto"
      padding={0}
      color="fg.muted"
      _hover={{ color: "fg" }}
      title={trace.conversationId ?? trace.traceId}
      onClick={() =>
        host.openOverlay({
          drawer: "traceV2Details",
          params: {
            traceId: trace.traceId,
            ...(isConversation ? { mode: "conversation" } : {}),
          },
        })
      }
      data-testid={`test-open-${trace.traceId}`}
    >
      <ExternalLink size={11} /> {isConversation ? "Open conversation" : "Open trace"}
    </Button>
  );
}

function VerdictBadge({
  trace,
  reading,
}: {
  trace: OnlineEvaluationTestTrace;
  reading: VerdictReading;
}) {
  const verdict = verdictOf({ answer: trace, reading });
  const was = changedFromWordsOf({ trace, reading });
  return (
    <HStack gap={1.5}>
      {was !== undefined && (
        <Text textStyle="xs" color="fg.muted" textDecoration="line-through" data-testid="test-was">
          {was}
        </Text>
      )}
      <RunVerdictBadge
        text={verdict.text}
        palette={VERDICT_PALETTE[verdict.tone]}
        variant={was === undefined ? "subtle" : "outline"}
        run={trace}
        testId="test-verdict"
      />
    </HStack>
  );
}

/** A judged row's end: its verdict, which opens the result, and Disagree under it. */
function JudgedEnd({
  judged,
  reading,
  isOpen,
  onToggleOpen,
  disagreeing,
}: {
  judged: OnlineEvaluationTestTrace;
  reading: VerdictReading;
  isOpen: boolean;
  onToggleOpen: () => void;
  disagreeing: Disagreeing | undefined;
}) {
  const isDisagreed = disagreeing?.isDisagreed(judged) ?? false;
  return (
    // Stacked, so beside Langy's panel the trace itself still has room.
    <VStack align="flex-end" gap={1} flexShrink={0}>
      <HStack gap={0.5}>
        <VerdictBadge trace={judged} reading={reading} />
        <Button
          size="2xs"
          variant="ghost"
          minWidth={6}
          paddingX={1}
          aria-label={isOpen ? "Hide the result" : "Show the result"}
          aria-expanded={isOpen}
          onClick={onToggleOpen}
          data-testid={`test-row-${judged.traceId}`}
        >
          {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </Button>
      </HStack>
      {disagreeing && judged.status === "processed" && (
        <Button
          size="2xs"
          variant={isDisagreed ? "subtle" : "ghost"}
          colorPalette={isDisagreed ? "orange" : "gray"}
          aria-pressed={isDisagreed}
          onClick={() => disagreeing.onToggle(judged)}
          data-testid={`test-disagree-${judged.traceId}`}
        >
          Disagree
        </Button>
      )}
    </VStack>
  );
}

/** The end of a row with no verdict: running, no longer matched, or Run. */
function UnjudgedEnd({
  trace,
  runOff,
  isRunningAll,
  onRun,
}: {
  trace: ListedTrace;
  runOff: string | undefined;
  isRunningAll: boolean;
  onRun: () => void;
}) {
  if (trace.row?.status === "running" || isRunningAll) {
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
    <HStack gap={2} flexShrink={0}>
      {trace.row?.status === "failed" && (
        <Text textStyle="2xs" color="fg.error">
          {testFailureWordsOf(trace.row.error)}
        </Text>
      )}
      <Tooltip content={runOff} disabled={runOff === undefined} showArrow>
        {/* The span keeps the reason readable over a button that takes no pointer. */}
        <span>
          <Button
            size="xs"
            variant="ghost"
            disabled={runOff !== undefined}
            onClick={onRun}
            data-testid={`test-run-${trace.traceId}`}
          >
            <Play size={12} /> Run
          </Button>
        </span>
      </Tooltip>
    </HStack>
  );
}

/** The row's text when trace's row is not installed: read from the variables the query gave. */
function RowLines({ trace }: { trace: ListedTrace }) {
  const lines = testRowLinesOf(trace);
  return (
    <Box flex={1} minWidth={0}>
      <Text textStyle="sm" fontWeight="medium" truncate lineHeight="1.35">
        {lines.title}
      </Text>
      {lines.subtitle !== undefined && (
        <Text textStyle="xs" color="fg.muted" truncate lineHeight="1.35">
          {lines.subtitle}
        </Text>
      )}
    </Box>
  );
}

/** The frame the rows and their placeholders share, so neither moves the page for the other. */
function RowsFrame({
  children,
  ...props
}: {
  children: ReactNode;
  "data-testid": string;
  "aria-busy"?: boolean;
}) {
  return (
    <VStack
      align="stretch"
      gap={0}
      borderWidth="1px"
      borderRadius="lg"
      bg="bg.panel"
      overflow="hidden"
      {...props}
    >
      {children}
    </VStack>
  );
}

function RowBox({ children }: { children: ReactNode }) {
  return (
    <Box borderBottomWidth="1px" borderColor="border.muted" _last={{ borderBottomWidth: 0 }}>
      {children}
    </Box>
  );
}

/** As many empty rows as are being read. */
export function TestRowsPlaceholder({ count, testId }: { count: number; testId: string }) {
  return (
    <RowsFrame data-testid={testId} aria-busy>
      {Array.from({ length: count }, (_unused, index) => (
        <RowBox key={index}>
          <VStack
            align="stretch"
            justify="center"
            gap={2}
            paddingX={3}
            paddingY={1.5}
            minHeight={ROW_MIN_HEIGHT}
          >
            <Skeleton height="14px" width="45%" borderRadius="sm" />
            <Skeleton height="12px" width="80%" borderRadius="sm" />
            <Skeleton height="12px" width="70%" borderRadius="sm" />
          </VStack>
        </RowBox>
      ))}
    </RowsFrame>
  );
}

export function TestRows({
  traces,
  reading,
  blockedReason,
  isReading,
  isRunningAll,
  disagreeing,
  onRunOne,
  filterTexts,
}: {
  filterTexts: readonly string[];
  traces: readonly ListedTrace[];
  reading: VerdictReading;
  /** Why no trace can be run now, said on hover of each Run. */
  blockedReason: string | undefined;
  /** Whether other rows are being read, which takes these away: they stay, but run nothing. */
  isReading: boolean;
  isRunningAll: boolean;
  disagreeing: Disagreeing | undefined;
  onRunOne: (row: ListedRowInput) => void;
}) {
  const [openId, setOpenId] = useState<string | undefined>(undefined);
  return (
    <RowsFrame data-testid="test-rows" aria-busy={isReading}>
      {traces.map((trace) => {
        const { traceId, conversationId, judged } = trace;
        const isOpen = openId === traceId && !!judged;
        const end = judged ? (
          <JudgedEnd
            judged={judged}
            reading={reading}
            isOpen={isOpen}
            onToggleOpen={() => setOpenId(isOpen ? undefined : traceId)}
            disagreeing={disagreeing}
          />
        ) : (
          <UnjudgedEnd
            trace={trace}
            runOff={blockedReason ?? (isReading ? "Other traces are being read." : undefined)}
            isRunningAll={isRunningAll}
            onRun={() =>
              onRunOne({ traceId, ...(conversationId === undefined ? {} : { conversationId }) })
            }
          />
        );
        return (
          <RowBox key={traceId}>
            <Box
              paddingX={3}
              paddingY={1.5}
              minHeight={ROW_MIN_HEIGHT}
              opacity={isReading ? 0.5 : 1}
              transition="opacity 0.15s"
              data-testid={`test-trace-${traceId}`}
            >
              <Lent
                of={TraceListRowToken}
                props={{
                  traceId,
                  ...testRowReadingOf({ ...trace, filterTexts }),
                  opens: conversationId === undefined ? "trace" : "conversation",
                  trailing: end,
                }}
                fallback={
                  <HStack gap={2}>
                    <RowLines trace={trace} />
                    {end}
                  </HStack>
                }
              />
            </Box>
            {isOpen && judged && (
              <Box paddingX={3} paddingBottom={3}>
                <JudgedResult
                  run={judged}
                  badge={<VerdictBadge trace={judged} reading={reading} />}
                  end={<OpenTraceLink trace={trace} />}
                  variables={judged.variables}
                  testId={`test-detail-${traceId}`}
                />
              </Box>
            )}
            {disagreeing?.askedAt === traceId && (
              <Box paddingX={3} paddingBottom={3}>
                {disagreeing.ask}
              </Box>
            )}
          </RowBox>
        );
      })}
    </RowsFrame>
  );
}
