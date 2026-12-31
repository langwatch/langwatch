/**
 * The editor's "Test it" column: the query's recent matches drawn as the Trace Explorer draws
 * them, each run alone or all side by side with the unsaved draft. A skipped row says why on
 * hover; a disagreed verdict goes to Langy. Nothing is reported (ADR-244).
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { Lent, useLentOperations } from "@langwatch/browser-host/lent";
import {
  Alert,
  Badge,
  Box,
  Button,
  HStack,
  IconButton,
  Skeleton,
  Spinner,
  Tabs,
  Text,
  Textarea,
  VStack,
} from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import type {
  OnlineEvaluationTestResult,
  OnlineEvaluationTestTrace,
} from "@langwatch/evaluation-contract";
import { LangyAskToken } from "@langwatch/langy-client";
import { nowEpochMs } from "@langwatch/time";
import { TraceListRowToken } from "@langwatch/trace-client";
import { ChevronDown, ChevronRight, ExternalLink, Play, Sparkles } from "lucide-react";
import { useState } from "react";

import type { RowRun, TestRun } from "../../behavior/use-online-evaluation-test.ts";
import { useSampleData } from "../../behavior/use-sample-data.ts";
import { VERDICT_PALETTE, verdictOf, type VerdictReading } from "../../model/judge-verdict.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import type { JudgedOn } from "../../model/online-evaluation-judged-on.ts";
import { spentBudgetWordsOf } from "../../model/online-evaluation-results-words.ts";
import { sampleBlockedReasonOf } from "../../model/online-evaluation-sample.ts";
import {
  filterTextsOf,
  langyFeedbackQuestionOf,
  skipWordsOf,
  testRowLinesOf,
  testRowReadingOf,
} from "../../model/online-evaluation-test-row.ts";
import {
  changedFromWordsOf,
  verdictTallyLineOf,
  versionAgreementLineOf,
} from "../../model/online-evaluation-test-verdicts.ts";
import { TestItMenu } from "../blocks/test-it-menu.tsx";
import { type SampleOffer, TestNoMatch } from "../blocks/test-no-match.tsx";
import { TestRangeControls, type TestRangeControlsProps } from "../blocks/test-range-controls.tsx";
import { ReadableValue } from "../elements/readable-value.tsx";
import { BacktestPane, type BacktestPaneProps } from "./backtest-pane.tsx";
import { SampleDataRows } from "./sample-data-rows.tsx";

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

function costText({
  costUsd,
  canViewCost,
}: {
  costUsd: number | null;
  canViewCost: boolean;
}): string {
  return canViewCost && costUsd !== null ? USD.format(costUsd) : "cost hidden";
}

/** The cost of the rows judged on their own, or null when none reported one. */
function rowsCostOf(traces: readonly OnlineEvaluationTestTrace[]): number | null {
  const costs = traces.flatMap((trace) => (trace.costUsd === null ? [] : [trace.costUsd]));
  return costs.length === 0 ? null : costs.reduce((sum, cost) => sum + cost, 0);
}

/** Opens the trace, or at conversation level the conversation, over the editor. */
function OpenTraceLink({
  traceId,
  conversationId,
}: {
  traceId: string;
  conversationId: string | undefined;
}) {
  const host = useMonitorHost();
  const isConversation = conversationId !== undefined;
  return (
    <Button
      variant="plain"
      size="2xs"
      height="auto"
      padding={0}
      color="fg.link"
      onClick={() =>
        host.openOverlay({
          drawer: "traceV2Details",
          params: { traceId, ...(isConversation ? { mode: "conversation" } : {}) },
        })
      }
      data-testid={`test-open-${traceId}`}
    >
      <ExternalLink size={11} /> {isConversation ? "Open conversation" : "Open trace"}{" "}
      {conversationId ?? traceId}
    </Button>
  );
}

function TraceDetail({
  trace,
  conversationId,
  canViewCost,
}: {
  trace: OnlineEvaluationTestTrace;
  conversationId: string | undefined;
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
      {trace.details && (
        <Text textStyle="sm" whiteSpace="pre-wrap">
          <Text as="span" fontWeight="semibold">
            Why:{" "}
          </Text>
          {trace.status === "skipped" ? skipWordsOf(trace.details) : trace.details}
        </Text>
      )}
      <VStack
        align="stretch"
        gap={3}
        borderWidth="1px"
        borderColor="border.muted"
        borderRadius="md"
        bg="bg.subtle"
        paddingX={3}
        paddingY={2.5}
      >
        {Object.entries(trace.variables).map(([name, value]) => (
          <VStack key={name} align="stretch" gap={1}>
            <Text textStyle="xs" fontWeight="medium" color="fg.muted">
              {name}
            </Text>
            <ReadableValue value={value} />
          </VStack>
        ))}
      </VStack>
      <HStack gap={2} textStyle="2xs" color="fg.subtle" flexWrap="wrap">
        <OpenTraceLink traceId={trace.traceId} conversationId={conversationId} />
        {canViewCost && trace.costUsd !== null && <span>{USD.format(trace.costUsd)}</span>}
      </HStack>
    </VStack>
  );
}

/** The judged answers the member disagreed with, by trace id; a later answer is not one of them. */
type Disagreed = ReadonlyMap<string, OnlineEvaluationTestTrace>;

function isDisagreedWith({
  disagreed,
  judged,
}: {
  disagreed: Disagreed;
  judged: OnlineEvaluationTestTrace | undefined;
}): boolean {
  return judged !== undefined && disagreed.get(judged.traceId) === judged;
}

/** One listed trace: what it was run on, and its verdict once judged. */
type ListedTrace = Readonly<{
  traceId: string;
  conversationId?: string;
  variables: Readonly<Record<string, unknown>>;
  judged: OnlineEvaluationTestTrace | undefined;
  row: RowRun | undefined;
}>;

function VerdictBadge({
  trace,
  reading,
}: {
  trace: OnlineEvaluationTestTrace;
  reading: VerdictReading;
}) {
  const verdict = verdictOf({ answer: trace, reading });
  const was = changedFromWordsOf({ trace, reading });
  const badge = (
    <Badge
      colorPalette={VERDICT_PALETTE[verdict.tone]}
      variant={was === undefined ? "subtle" : "outline"}
      data-testid="test-verdict"
    >
      {verdict.text}
    </Badge>
  );
  if (was !== undefined) {
    return (
      <HStack gap={1.5}>
        <Text textStyle="xs" color="fg.muted" textDecoration="line-through" data-testid="test-was">
          {was}
        </Text>
        {badge}
      </HStack>
    );
  }
  if (trace.status !== "skipped") return badge;
  return (
    <Tooltip content={skipWordsOf(trace.details)} showArrow>
      <span data-testid={`test-skip-why-${trace.traceId}`}>{badge}</span>
    </Tooltip>
  );
}

function RowEnd({
  trace,
  reading,
  canRun,
  isRunningAll,
  isOpen,
  isDisagreed,
  onRun,
  onToggleOpen,
  onToggleDisagree,
}: {
  trace: ListedTrace;
  reading: VerdictReading;
  canRun: boolean;
  isRunningAll: boolean;
  isOpen: boolean;
  isDisagreed: boolean;
  onRun: () => void;
  onToggleOpen: () => void;
  onToggleDisagree: () => void;
}) {
  if (trace.judged) {
    const canDisagree = trace.judged.status === "processed";
    return (
      // Stacked, so beside Langy's panel the trace itself still has room.
      <VStack align="flex-end" gap={1} flexShrink={0}>
        <HStack gap={1}>
          <VerdictBadge trace={trace.judged} reading={reading} />
          <IconButton
            size="2xs"
            variant="ghost"
            aria-label={isOpen ? "Hide what the judge read" : "Show what the judge read"}
            aria-expanded={isOpen}
            onClick={onToggleOpen}
            data-testid={`test-row-${trace.traceId}`}
          >
            {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </IconButton>
        </HStack>
        {canDisagree && (
          <Button
            size="2xs"
            variant={isDisagreed ? "subtle" : "ghost"}
            colorPalette={isDisagreed ? "orange" : "gray"}
            aria-pressed={isDisagreed}
            onClick={onToggleDisagree}
            data-testid={`test-disagree-${trace.traceId}`}
          >
            Disagree
          </Button>
        )}
      </VStack>
    );
  }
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

function TraceRows({
  traces,
  reading,
  canViewCost,
  canRun,
  isRunningAll,
  disagreed,
  onToggleDisagree,
  onRunOne,
  filterTexts,
}: {
  filterTexts: readonly string[];
  traces: readonly ListedTrace[];
  reading: VerdictReading;
  canViewCost: boolean;
  canRun: boolean;
  isRunningAll: boolean;
  disagreed: Disagreed;
  onToggleDisagree: (judged: OnlineEvaluationTestTrace) => void;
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
        const isOpen = openId === trace.traceId && !!trace.judged;
        const fails = !!trace.judged && verdictOf({ answer: trace.judged, reading }).tone === "bad";
        const end = (
          <RowEnd
            trace={trace}
            reading={reading}
            canRun={canRun}
            isRunningAll={isRunningAll}
            isOpen={isOpen}
            isDisagreed={isDisagreedWith({ disagreed, judged: trace.judged })}
            onToggleOpen={() => setOpenId(isOpen ? undefined : trace.traceId)}
            onToggleDisagree={() => trace.judged && onToggleDisagree(trace.judged)}
            onRun={() =>
              onRunOne({
                traceId: trace.traceId,
                ...(trace.conversationId === undefined
                  ? {}
                  : { conversationId: trace.conversationId }),
              })
            }
          />
        );
        return (
          <Box
            key={trace.traceId}
            borderBottomWidth="1px"
            borderColor="border.muted"
            _last={{ borderBottomWidth: 0 }}
            bg={isOpen && fails ? "red.subtle/40" : undefined}
          >
            <Box paddingX={3} paddingY={1.5} data-testid={`test-trace-${trace.traceId}`}>
              <Lent
                of={TraceListRowToken}
                props={{
                  traceId: trace.traceId,
                  ...testRowReadingOf({ ...trace, filterTexts }),
                  opens: trace.conversationId === undefined ? "trace" : "conversation",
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
            {!isOpen && trace.judged?.status === "error" && trace.judged.details && (
              <Text
                textStyle="xs"
                color="fg.error"
                truncate
                paddingX={3}
                paddingBottom={1.5}
                data-testid={`test-error-why-${trace.traceId}`}
              >
                {trace.judged.details}
              </Text>
            )}
            {isOpen && trace.judged && (
              <TraceDetail
                trace={trace.judged}
                conversationId={trace.conversationId}
                canViewCost={canViewCost}
              />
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

/** Said beside verdicts of a test whose evaluation is not running, as its budget is spent. */
function SpentBudgetNote({
  stop,
}: {
  stop: NonNullable<OnlineEvaluationTestResult["budgetStop"]>;
}) {
  const timeZone = useMonitorHost().timeZone();
  const [now] = useState(nowEpochMs);
  return (
    <Alert.Root status="warning" size="sm" data-testid="test-budget-spent">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>{spentBudgetWordsOf({ stop, now, timeZone })}</Alert.Title>
      </Alert.Content>
    </Alert.Root>
  );
}

/** The traces the panel lists: a finished whole run's, else the query's matches with their runs. */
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
    return result.traces.map((trace) => ({ ...trace, judged: trace, row: undefined }));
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

/** The member's disagreements, sent to Langy with a note on what the judge should have said. */
function LangyFeedback({
  judgedOn,
  verdicts,
  reading,
}: {
  judgedOn: JudgedOn;
  /** The answers the member disagreed with, at least one. */
  verdicts: readonly OnlineEvaluationTestTrace[];
  reading: VerdictReading;
}) {
  const loadLangy = useLentOperations(LangyAskToken);
  const [note, setNote] = useState("");
  const disagreements = verdicts.map((trace) => ({
    traceId: trace.traceId,
    verdict: verdictOf({ answer: trace, reading }).text,
  }));
  if (loadLangy === undefined) return null;
  const ask = async () => {
    const langy = await loadLangy();
    langy.ask({
      question: langyFeedbackQuestionOf({ judgedOn, disagreements, note }),
      askedFrom: "online-evaluation-editor",
    });
  };
  return (
    <VStack
      align="stretch"
      gap={2}
      borderWidth="1px"
      borderRadius="lg"
      bg="bg.panel"
      padding={3}
      data-testid="test-feedback"
    >
      <Text textStyle="xs" color="fg.muted">
        You disagree with {disagreements.length}{" "}
        {disagreements.length === 1 ? "verdict" : "verdicts"}.
      </Text>
      <Textarea
        size="sm"
        rows={2}
        autoresize
        aria-label="What the judge should have said"
        placeholder="Store credit is not a refund, so these should pass."
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      <Button
        size="xs"
        variant="outline"
        alignSelf="end"
        onClick={() => void ask()}
        data-testid="test-feedback-ask"
      >
        <Sparkles size={12} /> Ask Langy
      </Button>
    </VStack>
  );
}

function toggled({
  disagreed,
  judged,
}: {
  disagreed: Disagreed;
  judged: OnlineEvaluationTestTrace;
}): Disagreed {
  const next = new Map(disagreed);
  if (isDisagreedWith({ disagreed, judged })) next.delete(judged.traceId);
  else next.set(judged.traceId, judged);
  return next;
}

/** The listed rows a run left without a verdict: their request failed, or they match no longer. */
function notRunWordsOf(rows: readonly (RowRun | undefined)[]): string {
  const notRun = rows.filter((row) => row?.status === "failed" || row?.status === "gone").length;
  return notRun === 0 ? "" : ` · ${notRun} did not run`;
}

/** What the panel reads and how many of it, the plan or the verdicts so far, and Test it. */
function TestToolbar({
  reads,
  summary,
  agreement,
  isRunning,
  isBlocked,
  sample,
  onRun,
}: {
  reads: TestReadsView;
  sample: SampleOffer | undefined;
  summary: string | undefined;
  /** How many verdicts agree with the saved version; "" when none was compared. */
  agreement: string;
  isRunning: boolean;
  isBlocked: boolean;
  onRun: () => void;
}) {
  const plan = [reads.batchLine, reads.planLine].filter(Boolean).join(" · ");
  return (
    <VStack align="stretch" gap={1.5}>
      <HStack justify="space-between" gap={2} minHeight="32px">
        <TestRangeControls {...reads.controls} />
        <Button
          size="xs"
          variant="outline"
          bg="bg.panel"
          flexShrink={0}
          onClick={onRun}
          loading={isRunning}
          disabled={isBlocked}
          data-testid="run-test"
        >
          <Play size={12} /> Test it
        </Button>
        {sample && <TestItMenu label="Generate sample data" isMaking={false} {...sample} />}
      </HStack>
      {(plan !== "" || summary !== undefined) && (
        <HStack justify="space-between" gap={2} flexWrap="wrap" rowGap={0}>
          <Text textStyle="xs" color="fg.muted" data-testid="test-plan">
            {plan}
          </Text>
          {summary !== undefined && (
            <Text textStyle="xs" color="fg.muted" data-testid="test-summary">
              {summary}
            </Text>
          )}
        </HStack>
      )}
      {agreement !== "" && (
        <Text textStyle="xs" fontWeight="semibold" data-testid="test-agreement">
          {agreement}
        </Text>
      )}
      {reads.cutNote !== undefined && (
        <Text textStyle="xs" color="fg.muted" data-testid="test-range-cut">
          {reads.cutNote}
        </Text>
      )}
    </VStack>
  );
}

function YourTraces({
  sample,
  run,
  rows,
  budgetStop,
  preview: listed,
  hasNoConversationIds = false,
  hasUnreadImages = false,
  blockedReason,
  onRun,
  onRunOne,
  reading,
  canViewCost,
  reads,
  judgedOn,
  statement = "",
}: TestItPanelProps & Readonly<{ sample?: SampleOffer }>) {
  const [disagreed, setDisagreed] = useState<Disagreed>(new Map());
  const result = run.status === "done" ? run.result : undefined;
  const traces = listedTraces({ result, listed, rows });
  const judged = traces.flatMap((trace) => (trace.judged ? [trace.judged] : []));
  const isRunningAll = run.status === "running";
  const isRunningRows = Object.values(rows).some((row) => row.status === "running");
  const hasNoMatch = result
    ? result.traces.length === 0
    : run.status !== "running" && listed.status === "ready" && listed.traces.length === 0;
  const totalCost = result ? result.totalCostUsd : rowsCostOf(judged);
  const toggleDisagree = (one: OnlineEvaluationTestTrace) =>
    setDisagreed((current) => toggled({ disagreed: current, judged: one }));
  const disagreements = judged.filter((one) => isDisagreedWith({ disagreed, judged: one }));
  return (
    <VStack align="stretch" gap={2.5}>
      <TestToolbar
        reads={reads}
        summary={
          judged.length > 0
            ? `${verdictTallyLineOf({ traces: judged, reading })}${notRunWordsOf(traces.map((one) => one.row))} · ${costText({ costUsd: totalCost, canViewCost })}`
            : undefined
        }
        agreement={versionAgreementLineOf(judged)}
        isRunning={run.status === "running" || isRunningRows}
        isBlocked={!!blockedReason}
        sample={sample}
        onRun={onRun}
      />
      {blockedReason && (
        <Text textStyle="xs" color="fg.muted" data-testid="test-blocked">
          {blockedReason}
        </Text>
      )}
      {isRunningAll && traces.length === 0 && <Placeholder testId="test-running" />}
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
      {run.status !== "done" && listed.status === "loading" && (
        <Placeholder testId="test-preview-loading" />
      )}
      {run.status !== "done" && listed.status === "failed" && (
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
      {run.status === "idle" &&
        !blockedReason &&
        listed.status === "idle" &&
        !reading.isDeterministic && (
          <Text textStyle="xs" color="fg.muted" data-testid="test-idle">
            Each call is billed as a test.
          </Text>
        )}
      {hasNoMatch && (
        <TestNoMatch
          hasNoConversationIds={hasNoConversationIds}
          checkedWords={reads.checkedWords}
          widen={reads.widen}
          sample={sample}
        />
      )}
      {hasUnreadImages && (
        <Text textStyle="xs" color="fg.muted" data-testid="test-unread-images">
          Some of these traces hold images. The judge reads text only.
        </Text>
      )}
      {budgetStop && <SpentBudgetNote stop={budgetStop} />}
      {traces.length > 0 && (
        <TraceRows
          traces={traces}
          reading={reading}
          canViewCost={canViewCost}
          canRun={!blockedReason && !isRunningAll}
          isRunningAll={isRunningAll}
          disagreed={disagreed}
          onToggleDisagree={toggleDisagree}
          onRunOne={onRunOne}
          filterTexts={filterTextsOf(statement)}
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
      {judgedOn !== undefined && disagreements.length > 0 && (
        <LangyFeedback judgedOn={judgedOn} verdicts={disagreements} reading={reading} />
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

/** The range and count controls, and what a run of them will read and is expected to cost. */
export type TestReadsView = Readonly<{
  controls: TestRangeControlsProps;
  /** The latest batch's own dates, while that is the range. */
  batchLine?: string | undefined;
  planLine: string;
  /** Said of an empty list when the conditions were checked on only the first matches. */
  checkedWords?: string | undefined;
  /** Said when the project no longer keeps the start of the range. */
  cutNote?: string | undefined;
  /** Why an empty list is empty, and the one click that fills it. */
  widen?: Readonly<{ words: string; action: string; onWiden: () => void }> | undefined;
}>;

type TestItPanelProps = Readonly<{
  reads: TestReadsView;
  run: TestRun;
  /** Listed traces run on their own, by trace id. */
  rows: Readonly<Record<string, RowRun>>;
  /** The spent budget that skips the live runs, as the latest answer read it. */
  budgetStop?: OnlineEvaluationTestResult["budgetStop"];
  preview: TestPreview;
  /** Whether the list is empty because the range's traces carry no conversation id. */
  hasNoConversationIds?: boolean;
  /** Whether a listed trace holds an image, which the judge does not see. */
  hasUnreadImages?: boolean;
  /** Whether the member holds `cost:view`; without it every cost reads as hidden. */
  canViewCost: boolean;
  blockedReason: string | undefined;
  onRun: () => void;
  onRunOne: (row: ListedRow) => void;
  reading: VerdictReading;
  /** The query, whose filter texts a conversation row looks for in its messages. */
  statement?: string | undefined;
  /** What the judge runs on, which Langy reads when the member disagrees with a verdict. */
  judgedOn?: JudgedOn | undefined;
  /** The draft that the Dataset tab and sample data run; without it neither is offered. */
  backtest?: BacktestPaneProps;
  /** Whether it groups a whole range into topics, which has no verdict for one row. */
  isTopics?: boolean;
}>;

/** The member's traces, or sample rows in their place once some were asked for. */
function TracesOrSample({
  draft: { projectId, draft, variables, blockedReason },
  ...props
}: TestItPanelProps & Readonly<{ draft: BacktestPaneProps }>) {
  const { judgedOn, reading, isTopics = false } = props;
  const sample = useSampleData({ projectId, draft, variables, judgedOn: judgedOn?.text ?? "" });
  const sampleBlockedReason = sampleBlockedReasonOf({ isTopics, variables, blockedReason });
  if (sample.isShown) {
    return (
      <SampleDataRows
        sample={sample}
        variables={variables}
        reading={reading}
        blockedReason={blockedReason}
        sampleBlockedReason={sampleBlockedReason}
      />
    );
  }
  return (
    <YourTraces {...props} sample={{ blockedReason: sampleBlockedReason, onMake: sample.make }} />
  );
}

export function TestItPanel(props: TestItPanelProps) {
  return (
    <VStack align="stretch" gap={2} data-testid="test-it" data-tour="test-it">
      <Text as="h2" textStyle="sm" fontWeight="semibold" minHeight="28px" lineHeight="28px">
        Test it
      </Text>
      <Tabs.Root defaultValue="traces" size="sm" variant="line" colorPalette="orange" lazyMount>
        <Tabs.List>
          <Tabs.Trigger value="traces">Your traces</Tabs.Trigger>
          <Tabs.Trigger value="dataset" data-testid="dataset-tab">
            Dataset
          </Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="traces" paddingTop={3}>
          {props.backtest ? (
            <TracesOrSample {...props} draft={props.backtest} />
          ) : (
            <YourTraces {...props} />
          )}
        </Tabs.Content>
        <Tabs.Content value="dataset" paddingTop={3}>
          {props.backtest && <BacktestPane {...props.backtest} />}
        </Tabs.Content>
      </Tabs.Root>
    </VStack>
  );
}
