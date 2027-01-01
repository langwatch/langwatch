/**
 * The editor's "Test it" column: the query's recent matches drawn as the Trace Explorer draws
 * them, each run alone or all side by side with the unsaved draft. A verdict says why on
 * hover; a disagreed one goes to Langy. Nothing is reported (ADR-244).
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { useLentOperations } from "@langwatch/browser-host/lent";
import { Alert, Button, HStack, Tabs, Text, VStack } from "@langwatch/design-system/primitives";
import type {
  OnlineEvaluationTestResult,
  OnlineEvaluationTestTrace,
} from "@langwatch/evaluation-contract";
import { LangyAskToken } from "@langwatch/langy-client";
import { nowEpochMs } from "@langwatch/time";
import { Play } from "lucide-react";
import { useState } from "react";

import type { RowRun, TestRun } from "../../behavior/use-online-evaluation-test.ts";
import { useSampleData } from "../../behavior/use-sample-data.ts";
import { verdictOf, type VerdictReading } from "../../model/judge-verdict.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import type { JudgedOn } from "../../model/online-evaluation-judged-on.ts";
import { spentBudgetWordsOf } from "../../model/online-evaluation-results-words.ts";
import { sampleBlockedReasonOf } from "../../model/online-evaluation-sample.ts";
import { filterTextsOf } from "../../model/online-evaluation-test-row.ts";
import {
  verdictTallyLineOf,
  versionAgreementLineOf,
} from "../../model/online-evaluation-test-verdicts.ts";
import { TestItMenu } from "../blocks/test-it-menu.tsx";
import { type SampleOffer, TestNoMatch } from "../blocks/test-no-match.tsx";
import { TestRangeControls, type TestRangeControlsProps } from "../blocks/test-range-controls.tsx";
import { BacktestPane, type BacktestPaneProps } from "./backtest-pane.tsx";
import { LangyFeedback } from "./langy-feedback.tsx";
import { SampleDataRows } from "./sample-data-rows.tsx";
import {
  type Disagreeing,
  type ListedTrace,
  testFailureWordsOf,
  TestRows,
  TestRowsPlaceholder,
} from "./test-it-rows.tsx";
import { PickedTitle, PickTraces, type TracePicking } from "./trace-picking.tsx";

/** How many empty rows stand for a list whose length is not picked. */
const DEFAULT_ROWS = 5;

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

/** The end of the summary: the cost, that it is hidden, or nothing where no run reported one. */
function costEndOf({
  costUsd,
  canViewCost,
}: {
  costUsd: number | null;
  canViewCost: boolean;
}): string {
  if (!canViewCost) return " · cost hidden";
  return costUsd === null ? "" : ` · ${USD.format(costUsd)}`;
}

/** The cost of the rows judged on their own, or null when none reported one. */
function rowsCostOf(traces: readonly OnlineEvaluationTestTrace[]): number | null {
  const costs = traces.flatMap((trace) => (trace.costUsd === null ? [] : [trace.costUsd]));
  return costs.length === 0 ? null : costs.reduce((sum, cost) => sum + cost, 0);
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

/** The verdicts the member disagrees with, and why, asked in the row of the latest one. */
function useDisagreeing({
  judged,
  judgedOn,
  reading,
}: {
  judged: readonly OnlineEvaluationTestTrace[];
  judgedOn: JudgedOn | undefined;
  reading: VerdictReading;
}): Disagreeing | undefined {
  const hasLangy = useLentOperations(LangyAskToken) !== undefined;
  const [disagreed, setDisagreed] = useState<Disagreed>(new Map());
  const [note, setNote] = useState("");
  if (!hasLangy || judgedOn === undefined) return undefined;
  const current = new Set(judged);
  // In the order they were disagreed with, without those judged again since.
  const standing = [...disagreed.values()].filter((one) => current.has(one));
  const latest = standing.at(-1);
  return {
    isDisagreed: (one) => standing.includes(one),
    onToggle: (one) => {
      if (standing.length === 0) setNote("");
      setDisagreed(toggled({ disagreed, judged: one }));
    },
    askedAt: latest?.traceId,
    ask: latest && (
      <LangyFeedback
        key={latest.traceId}
        judgedOn={judgedOn}
        disagreements={standing.map((trace) => ({
          traceId: trace.traceId,
          verdict: verdictOf({ answer: trace, reading }).text,
        }))}
        note={note}
        onNote={setNote}
      />
    ),
  };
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
  const shown = listed.status === "loading" ? listed.previous : undefined;
  const traces = listed.status === "ready" ? listed.traces : (shown ?? []);
  return traces.map((trace) => {
    const row = rows[trace.traceId];
    const judged = row?.status === "done" ? row.trace : undefined;
    // A judged row shows what it was run on, which may differ from the list if the trace changed.
    return { ...trace, ...(judged ? { variables: judged.variables } : {}), judged, row };
  });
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
  const { picking } = reads;
  const isPicked = picking !== undefined && picking.picked.length > 0;
  const plan = [reads.batchLine, reads.planLine].filter(Boolean).join(" · ");
  return (
    <VStack align="stretch" gap={1.5}>
      <HStack justify="space-between" gap={2} minHeight="32px">
        {isPicked ? <PickedTitle picking={picking} /> : <TestRangeControls {...reads.controls} />}
        <HStack gap={1} flexShrink={0}>
          <Button
            size="xs"
            variant="outline"
            bg="bg.panel"
            onClick={onRun}
            loading={isRunning}
            disabled={isBlocked}
            data-testid="run-test"
          >
            <Play size={12} /> Test it
          </Button>
          {sample && <TestItMenu label="Generate sample data" isMaking={false} {...sample} />}
        </HStack>
      </HStack>
      {/* Always there, so the list does not move once this is known. */}
      <Text textStyle="xs" color="fg.muted" minHeight="16px" truncate data-testid="test-plan">
        {plan}
      </Text>
      <HStack justify="space-between" gap={2} minHeight="32px">
        {picking && <PickTraces picking={picking} />}
        {summary !== undefined && (
          <Text textStyle="xs" color="fg.muted" textAlign="end" data-testid="test-summary">
            {summary}
          </Text>
        )}
      </HStack>
      {agreement !== "" && (
        <Text textStyle="xs" fontWeight="semibold" data-testid="test-agreement">
          {agreement}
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
  const result = run.status === "done" ? run.result : undefined;
  const traces = listedTraces({ result, listed, rows });
  const judged = traces.flatMap((trace) => (trace.judged ? [trace.judged] : []));
  const isRunningAll = run.status === "running";
  const isRunningRows = Object.values(rows).some((row) => row.status === "running");
  const hasNoMatch = result
    ? result.traces.length === 0
    : run.status !== "running" && listed.status === "ready" && listed.traces.length === 0;
  const totalCost = result ? result.totalCostUsd : rowsCostOf(judged);
  const disagreeing = useDisagreeing({ judged, judgedOn, reading });
  const isReading = result === undefined && listed.status === "loading";
  const rowsToCome = reads.controls.count ?? DEFAULT_ROWS;
  return (
    <VStack align="stretch" gap={2.5}>
      <TestToolbar
        reads={reads}
        summary={
          judged.length > 0
            ? `${verdictTallyLineOf({ traces: judged, reading })}${notRunWordsOf(traces.map((one) => one.row))}${costEndOf({ costUsd: totalCost, canViewCost })}`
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
      {isRunningAll && traces.length === 0 && (
        <TestRowsPlaceholder count={rowsToCome} testId="test-running" />
      )}
      {run.status === "failed" && (
        <Alert.Root status="error" size="sm" data-testid="test-failed">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{testFailureWordsOf(run.error)}</Alert.Title>
          </Alert.Content>
          {!blockedReason && (
            <Button size="xs" variant="outline" onClick={onRun}>
              Retry
            </Button>
          )}
        </Alert.Root>
      )}
      {isReading && !isRunningAll && traces.length === 0 && (
        <TestRowsPlaceholder count={rowsToCome} testId="test-preview-loading" />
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
      {reads.leftOutNote !== undefined && (
        <Text textStyle="xs" color="fg.muted" data-testid="picked-traces-left-out">
          {reads.leftOutNote}
        </Text>
      )}
      {hasNoMatch && reads.leftOutNote === undefined && (
        <TestNoMatch
          hasNoConversationIds={hasNoConversationIds}
          checkedWords={reads.checkedWords}
          widen={reads.widen}
          sample={sample}
        />
      )}
      {budgetStop && <SpentBudgetNote stop={budgetStop} />}
      {traces.length > 0 && (
        <TestRows
          traces={traces}
          reading={reading}
          canRun={!blockedReason && !isRunningAll}
          isReading={isReading}
          isRunningAll={isRunningAll}
          disagreeing={disagreeing}
          onRunOne={onRunOne}
          filterTexts={filterTextsOf(statement)}
        />
      )}
      {/* Under the rows, as both are known only once the rows are. */}
      {reads.cutNote !== undefined && (
        <Text textStyle="xs" color="fg.muted" data-testid="test-range-cut">
          {reads.cutNote}
        </Text>
      )}
      {hasUnreadImages && (
        <Text textStyle="xs" color="fg.muted" data-testid="test-unread-images">
          Some of these traces hold images. The judge reads text only.
        </Text>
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

type PreviewedTrace = Readonly<{
  traceId: string;
  conversationId?: string;
  variables: Record<string, unknown>;
}>;

/** The query's matches before a run: not asked for yet, being read, or read. */
export type TestPreview =
  | Readonly<{ status: "idle" }>
  /** While being read, the rows listed before stay on screen; absent when there were none. */
  | Readonly<{ status: "loading"; previous?: readonly PreviewedTrace[] }>
  | Readonly<{ status: "failed"; retry: () => void }>
  | Readonly<{ status: "ready"; traces: readonly PreviewedTrace[] }>;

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
  /** Choosing traces by hand in place of the latest matches. */
  picking?: TracePicking | undefined;
  /** Said of picked traces that are not in the list. */
  leftOutNote?: string | undefined;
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
