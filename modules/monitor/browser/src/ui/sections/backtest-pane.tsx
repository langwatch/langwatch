/**
 * The Backtest tab of Test it: the unsaved draft on the latest past traces its query matched,
 * each verdict beside the saved evaluation's, or on a dataset with an expected column.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { Lent } from "@langwatch/browser-host/lent";
import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";
import {
  Box,
  Button,
  Grid,
  HStack,
  NativeSelect,
  Skeleton,
  Spinner,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import type {
  OnlineEvaluationBacktestRow,
  OnlineEvaluationTraceBacktestRow,
} from "@langwatch/evaluation-contract";
import { TraceListRowToken } from "@langwatch/trace-client";
import { ArrowRight, Play } from "lucide-react";
import { useState } from "react";

import {
  type BackgroundBacktest,
  type BackgroundBacktestInput,
  useBackgroundBacktest,
} from "../../behavior/use-background-backtest.ts";
import {
  type BacktestDataset,
  type BacktestRun,
  type TraceBacktestRun,
  useBacktestDatasets,
  useBacktestRowCount,
  useOnlineEvaluationBacktest,
  useOnlineEvaluationTraceBacktest,
} from "../../behavior/use-online-evaluation-backtest.ts";
import { type StartInput, testDraftOf } from "../../behavior/use-online-evaluation-test.ts";
import {
  backgroundConfirmWordsOf,
  backtestSizeOf,
  isBackgroundSize,
  isBacktestActive,
  paneLimitOf,
} from "../../model/online-evaluation-background-backtest.ts";
import {
  agreementLineOf,
  BACKTEST_ROW_LIMIT,
  type BacktestColumns,
  backtestFailureWordsOf,
  backtestRowTitleOf,
  backtestWaitingWordsOf,
  type BacktestSource,
  columnOf,
  columnsForDataset,
  disagreeingTracesOf,
  datasetPlanLineOf,
  traceAgreementLineOf,
  type TraceBacktestProgress,
  verdictTallyLineOf,
} from "../../model/online-evaluation-backtest.ts";
import {
  BACKTEST_COUNTS,
  DATASET_BACKTEST_COUNTS,
  LAST_SEVEN_DAYS,
  testCostWordsOf,
  type TestCount,
  testCheckedWordsOf,
  testCutNoteOf,
  type TestEstimate,
  type TestRange,
  testRangeIssueOf,
  testWindowOf,
} from "../../model/online-evaluation-test-range.ts";
import {
  filterTextsOf,
  testRowLinesOf,
  testRowReadingOf,
} from "../../model/online-evaluation-test-row.ts";
import {
  BacktestNotice,
  BacktestRowList,
  DatasetVerdictRow,
  DisagreesChoice,
  TraceVerdict,
} from "../blocks/backtest-verdicts.tsx";
import { TestCountSelect, TestRangeControls } from "../blocks/test-range-controls.tsx";
import { BackgroundBacktestRun } from "./background-backtest.tsx";

const SOURCES = [
  { value: "traces", label: "Past traces" },
  { value: "dataset", label: "Dataset" },
];

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

export type BacktestPaneProps = Readonly<{
  projectId: string;
  /** The unsaved evaluation as Test it runs it. */
  draft: StartInput;
  /** The variables the query selects, which each read a column. */
  variables: readonly string[];
  /** The variables the judge runs without, so they need no column. */
  optionalVariables?: readonly string[] | undefined;
  /** Why the draft cannot be run, shared with Your traces. */
  blockedReason: string | undefined;
  canViewCost: boolean;
  /** The saved evaluation being edited, whose stored verdicts past traces are compared with. */
  monitorId?: string | undefined;
  /** What the cost strip counted, for the expected cost of a run. */
  estimate?: TestEstimate | undefined;
  /** What one example is called: "traces" or "conversations". */
  noun?: string;
}>;

function ColumnSelect({
  label,
  value,
  columns,
  emptyOption,
  onChange,
  testId,
}: {
  label: string;
  value: string;
  columns: readonly string[];
  emptyOption: string;
  onChange: (column: string) => void;
  testId: string;
}) {
  return (
    <NativeSelect.Root size="xs">
      <NativeSelect.Field
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        textOverflow="ellipsis"
        data-testid={testId}
      >
        <option value="">{emptyOption}</option>
        {columns.map((column) => (
          <option key={column} value={column}>
            {column}
          </option>
        ))}
      </NativeSelect.Field>
      <NativeSelect.Indicator />
    </NativeSelect.Root>
  );
}

function VariableLabel({ name }: { name: string }) {
  return (
    <Text
      textStyle="xs"
      fontFamily="mono"
      fontWeight="semibold"
      color="orange.fg"
      bg="orange.solid/8"
      borderRadius="sm"
      paddingX={1.5}
      paddingY={0.5}
      truncate
    >
      {`{{${name}}}`}
    </Text>
  );
}

/** Each variable's column and the expected answer's column, for the picked dataset. */
function ColumnMapping({
  dataset,
  variables,
  optional,
  columns,
  expectedColumn,
  onPick,
  onPickExpected,
}: {
  dataset: BacktestDataset;
  variables: readonly string[];
  optional: readonly string[];
  columns: Readonly<Record<string, string>>;
  expectedColumn: string;
  onPick: (variable: string, column: string) => void;
  onPickExpected: (column: string) => void;
}) {
  return (
    <VStack align="stretch" gap={1.5} data-testid="backtest-mapping">
      <Grid templateColumns="minmax(0, 0.8fr) auto minmax(0, 1fr)" gap={2} alignItems="center">
        {variables.map((variable) => (
          <Box key={variable} display="contents">
            <VariableLabel name={variable} />
            <ArrowRight size={14} aria-hidden />
            <ColumnSelect
              label={`Column for ${variable}`}
              value={columnOf({ columns, variable }) ?? ""}
              columns={dataset.columns}
              emptyOption={optional.includes(variable) ? "None, leave it out" : "Pick a column"}
              onChange={(column) => onPick(variable, column)}
              testId={`backtest-column-${variable}`}
            />
          </Box>
        ))}
        <Text textStyle="xs" color="fg.muted">
          Expected answer
        </Text>
        <ArrowRight size={14} aria-hidden />
        <ColumnSelect
          label="Expected answer column"
          value={expectedColumn}
          columns={dataset.columns}
          emptyOption="None, compare nothing"
          onChange={onPickExpected}
          testId="backtest-expected"
        />
      </Grid>
    </VStack>
  );
}

/** Every row, or the ones that disagree: offered once a verdict does. */
function useDisagreeing() {
  const [isOnly, setIsOnly] = useState(false);
  return ({ rows }: { rows: readonly Readonly<{ agrees: boolean | null }>[] }) => {
    const count = rows.filter((row) => row.agrees === false).length;
    const control = <DisagreesChoice count={count} isOnly={isOnly} onChange={setIsOnly} />;
    return { isOnly: isOnly && count > 0, control };
  };
}

/** Why a run ended before its last row; nothing for one that ran to the end. */
function StoppedByBudget({ error }: { error: unknown }) {
  if (error === undefined) return null;
  return (
    <BacktestNotice
      status="warning"
      words={backtestFailureWordsOf(error)}
      testId="backtest-stopped"
    />
  );
}

function BacktestRows({ rows }: { rows: readonly OnlineEvaluationBacktestRow[] }) {
  return (
    <BacktestRowList>
      {rows.map((row) => (
        <DatasetVerdictRow
          key={row.rowId}
          rowId={row.rowId}
          title={backtestRowTitleOf(row)}
          verdict={row}
        />
      ))}
    </BacktestRowList>
  );
}

function RunResult({
  run,
  expectedColumn,
  canViewCost,
  onRetry,
}: {
  run: BacktestRun;
  expectedColumn: string;
  canViewCost: boolean;
  onRetry: () => void;
}) {
  const disagreeing = useDisagreeing();
  if (run.status === "running" && run.result === undefined) {
    return (
      <VStack align="stretch" gap={1.5} data-testid="backtest-running">
        {Array.from({ length: 3 }, (_unused, index) => (
          <Skeleton key={index} height="40px" borderRadius="md" />
        ))}
      </VStack>
    );
  }
  if (run.status === "failed") {
    return (
      <BacktestNotice
        status="error"
        words={backtestFailureWordsOf(run.error)}
        onRetry={onRetry}
        testId="backtest-failed"
      />
    );
  }
  if (run.status === "idle" || run.result === undefined) return null;
  const { result } = run;
  const isRunning = run.status === "running";
  if (result.rowCount === 0) {
    return (
      <Text textStyle="xs" color="fg.muted" data-testid="backtest-empty">
        This dataset has no rows.
      </Text>
    );
  }
  const { asked, rowCount, rows } = result;
  const notRun = asked - rows.length;
  const show = disagreeing({ rows });
  const notes = [
    isRunning ? `${rows.length} of ${asked} rows judged so far.` : "",
    !isRunning && rowCount > asked ? `Ran on the first ${asked} of ${rowCount} rows.` : "",
    !isRunning && notRun > 0 ? `${notRun} of them did not run.` : "",
    !isRunning && expectedColumn !== "" && result.agreement.compared === 0
      ? `No verdict could be compared with ${expectedColumn}.`
      : "",
    canViewCost && result.totalCostUsd !== null ? `Cost ${USD.format(result.totalCostUsd)}.` : "",
  ].filter((note) => note !== "");
  return (
    <VStack align="stretch" gap={2}>
      <StoppedByBudget error={result.stoppedBy} />
      {show.control}
      <BacktestRows rows={show.isOnly ? rows.filter((row) => row.agrees === false) : rows} />
      {notes.length > 0 && (
        <Text textStyle="xs" color="fg.muted" data-testid="backtest-notes">
          {notes.join(" ")}
        </Text>
      )}
    </VStack>
  );
}

/**
 * Run backtest: the pane's own requests for a short run, and for a long one a question with its
 * cost first, then a run the worker judges.
 */
function RunBacktest({
  background,
  input,
  size,
  isAtMost,
  isCountingRows = false,
  noun,
  estimate = {},
  isRunning,
  isBlocked,
  onRun,
  onBackgroundRun,
}: {
  background: BackgroundBacktest;
  input: BackgroundBacktestInput;
  /** How many rows the run is over. */
  size: number;
  /** Whether fewer rows than that may be there. */
  isAtMost: boolean;
  /** Whether the dataset's rows are still being counted, so a long run waits for its size. */
  isCountingRows?: boolean;
  noun: string;
  estimate?: TestEstimate | undefined;
  isRunning: boolean;
  isBlocked: boolean;
  /** Runs it with the pane's own requests. */
  onRun: () => void;
  /** Forgets the pane's own run, once a background one is accepted in its place. */
  onBackgroundRun: () => void;
}) {
  const [isAsking, setIsAsking] = useState(false);
  const isBackground = isBackgroundSize(size);
  const isUnderWay = background.isStarting || isBacktestActive(background.run);
  const words = backgroundConfirmWordsOf({ size, isAtMost, noun, estimate });
  const runInPane = () => {
    background.leave(input.source.kind);
    onRun();
  };
  return (
    <>
      <Button
        size="xs"
        variant="outline"
        bg="bg.panel"
        flexShrink={0}
        onClick={isBackground ? () => setIsAsking(true) : runInPane}
        loading={isRunning || (isBackground && (isUnderWay || isCountingRows))}
        disabled={isBlocked}
        data-testid="run-backtest"
      >
        <Play size={12} /> Run backtest
      </Button>
      <ConfirmDialog
        open={isAsking && !isBlocked}
        onClose={() => setIsAsking(false)}
        onConfirm={() => {
          setIsAsking(false);
          background.start(input, onBackgroundRun);
        }}
        title={words.title}
        description={words.description}
        confirmLabel="Run backtest"
        tone="default"
      />
    </>
  );
}

/** The background run of the source shown, under why a start with the same picks was refused. */
function BackgroundResult({
  background,
  input,
  ...shown
}: {
  background: BackgroundBacktest;
  input: BackgroundBacktestInput;
  projectId: string;
  noun: string;
  canViewCost: boolean;
}) {
  const { run } = background;
  const startError = background.startErrorFor(input);
  const isOther = run !== undefined && run.source !== input.source.kind;
  return (
    <>
      {startError !== undefined && (
        <BacktestNotice
          status="error"
          words={backtestFailureWordsOf(startError)}
          testId="background-backtest-refused"
        />
      )}
      {!isOther && <BackgroundBacktestRun background={background} draft={input.draft} {...shown} />}
    </>
  );
}

/** The dataset source's run and picks, held by the pane so the other source does not lose them. */
function useDatasetSource({ projectId }: { projectId: string }) {
  const backtest = useOnlineEvaluationBacktest({ projectId });
  const [datasetId, setDatasetId] = useState("");
  const [picked, setPicked] = useState<BacktestColumns>({});
  const [expectedColumn, setExpectedColumn] = useState("");
  const [count, setCount] = useState<TestCount>(BACKTEST_ROW_LIMIT);
  /** Another dataset has other columns, so a cleared variable gets its suggestion again. */
  const pickDataset = (id: string) => {
    setDatasetId(id);
    setPicked((current) =>
      Object.fromEntries(Object.entries(current).filter(([, column]) => column !== "")),
    );
  };
  const pickColumn = (variable: string, column: string) =>
    setPicked((current) => ({ ...current, [variable]: column }));
  return {
    backtest,
    datasetId,
    pickDataset,
    picked,
    pickColumn,
    expectedColumn,
    setExpectedColumn,
    count,
    setCount,
  };
}

function DatasetBacktest({
  projectId,
  draft,
  variables,
  optionalVariables: optional = [],
  blockedReason,
  canViewCost,
  estimate,
  source,
  background,
}: BacktestPaneProps & {
  source: ReturnType<typeof useDatasetSource>;
  background: BackgroundBacktest;
}) {
  const listed = useBacktestDatasets({ projectId });
  const { backtest, datasetId, picked, expectedColumn, count } = source;
  const { rowCount, isLoading: isCountingRows } = useBacktestRowCount({ projectId, datasetId });
  const dataset = listed.datasets.find((one) => one.id === datasetId);
  const columns = dataset ? columnsForDataset({ variables, columns: dataset.columns, picked }) : {};
  const expected = dataset?.columns.includes(expectedColumn) ? expectedColumn : "";
  const size = backtestSizeOf({ limit: count, rowCount });
  const request = { draft, datasetId, columns, expectedColumn: expected, limit: count };
  const input: BackgroundBacktestInput = {
    draft: testDraftOf(draft),
    source: {
      kind: "dataset",
      datasetId,
      columns,
      expectedColumn: expected === "" ? null : expected,
      limit: count,
    },
  };
  const run = backtest.runFor(request);
  const waiting =
    blockedReason ?? backtestWaitingWordsOf({ datasetId, variables, optional, columns });
  const agreement =
    (run.status === "done" || run.status === "running") && run.result !== undefined
      ? agreementLineOf({ result: run.result, expectedColumn: expected })
      : "";
  const costWordsOf = (rows: number) =>
    testCostWordsOf({ count: rows, costPerCallUsd: estimate?.costPerCallUsd });
  const plan = datasetPlanLineOf({
    limit: count,
    rowCount,
    costWordsOf,
  });
  // The pane judges no more than it was sized for, should the dataset have grown meanwhile.
  const start = () => void backtest.start(request, { limit: paneLimitOf(size) });

  if (listed.isLoading) return <Skeleton height="32px" borderRadius="md" />;
  if (listed.isError) {
    return (
      <BacktestNotice
        status="error"
        words="Couldn't list the project's datasets."
        onRetry={listed.retry}
        testId="backtest-datasets-failed"
      />
    );
  }
  if (listed.datasets.length === 0) {
    return (
      <Text textStyle="xs" color="fg.muted" data-testid="backtest-no-datasets">
        This project has no datasets yet. Create one on the Datasets page, with a column per
        variable and one for the answer you expect.
      </Text>
    );
  }
  return (
    <VStack align="stretch" gap={2.5}>
      <NativeSelect.Root size="sm">
        <NativeSelect.Field
          aria-label="Dataset"
          value={datasetId}
          onChange={(event) => source.pickDataset(event.target.value)}
          textOverflow="ellipsis"
          data-testid="backtest-dataset"
        >
          <option value="">Pick a dataset</option>
          {listed.datasets.map((one) => (
            <option key={one.id} value={one.id}>
              {one.name}
            </option>
          ))}
        </NativeSelect.Field>
        <NativeSelect.Indicator />
      </NativeSelect.Root>
      {dataset && (
        <ColumnMapping
          dataset={dataset}
          variables={variables}
          optional={optional}
          columns={columns}
          expectedColumn={expected}
          onPick={source.pickColumn}
          onPickExpected={source.setExpectedColumn}
        />
      )}
      <HStack justify="space-between" gap={2}>
        <TestCountSelect
          count={count}
          counts={DATASET_BACKTEST_COUNTS}
          onCountChange={source.setCount}
          noun="rows"
        />
        <RunBacktest
          background={background}
          input={input}
          size={size}
          isAtMost={rowCount === undefined}
          isCountingRows={isCountingRows}
          noun="rows"
          estimate={estimate}
          isRunning={run.status === "running"}
          isBlocked={waiting !== "" || rowCount === 0}
          onRun={start}
          onBackgroundRun={backtest.clear}
        />
      </HStack>
      <Text
        textStyle="xs"
        color={agreement === "" ? "fg.muted" : "fg"}
        fontWeight={agreement === "" ? "normal" : "semibold"}
        data-testid={agreement === "" ? "backtest-waiting" : "backtest-agreement"}
      >
        {agreement || waiting || plan}
      </Text>
      <BackgroundResult
        background={background}
        input={input}
        projectId={projectId}
        noun="rows"
        canViewCost={canViewCost}
      />
      <RunResult run={run} expectedColumn={expected} canViewCost={canViewCost} onRetry={start} />
    </VStack>
  );
}

/** What a listed trace shows at its end: its verdict, that it is being judged, or neither. */
function TraceRowEnd({
  traceId,
  row,
  isRunning,
}: {
  traceId: string;
  row: OnlineEvaluationTraceBacktestRow | undefined;
  isRunning: boolean;
}) {
  if (row) return <TraceVerdict verdict={row} />;
  if (isRunning) {
    return <Spinner size="xs" color="fg.muted" data-testid={`backtest-judging-${traceId}`} />;
  }
  return (
    <Text
      textStyle="2xs"
      color="fg.muted"
      flexShrink={0}
      data-testid={`backtest-not-run-${traceId}`}
    >
      Did not run
    </Text>
  );
}

/**
 * Every listed trace as the trace's own row, from before it is judged, so its text is there when
 * its verdict comes. Without trace's row, the variables.
 */
function TraceBacktestRows({
  result,
  isRunning,
  filterTexts,
}: {
  result: TraceBacktestProgress;
  isRunning: boolean;
  filterTexts: readonly string[];
}) {
  const judged = new Map(result.rows.map((row) => [row.traceId, row]));
  return (
    <BacktestRowList>
      {result.traces.map((trace) => {
        const verdict = judged.get(trace.traceId);
        const row = verdict ?? trace;
        const lines = testRowLinesOf(row);
        const end = <TraceRowEnd traceId={trace.traceId} row={verdict} isRunning={isRunning} />;
        return (
          <Box
            key={row.traceId}
            paddingX={3}
            paddingY={1.5}
            borderBottomWidth="1px"
            borderColor="border.muted"
            _last={{ borderBottomWidth: 0 }}
            data-testid={`backtest-row-${row.traceId}`}
          >
            <Lent
              of={TraceListRowToken}
              props={{
                traceId: row.traceId,
                ...testRowReadingOf({ ...row, filterTexts }),
                opens: row.conversationId === undefined ? "trace" : "conversation",
                trailing: end,
              }}
              fallback={
                <HStack gap={2}>
                  <Box flex={1} minWidth={0}>
                    <Text textStyle="sm" fontWeight="medium" truncate>
                      {lines.title}
                    </Text>
                    {lines.subtitle !== undefined && (
                      <Text textStyle="xs" color="fg.muted" truncate>
                        {lines.subtitle}
                      </Text>
                    )}
                  </Box>
                  {end}
                </HStack>
              }
            />
          </Box>
        );
      })}
    </BacktestRowList>
  );
}

function TraceRunResult({
  run,
  noun,
  canViewCost,
  onRetry,
  filterTexts,
}: {
  filterTexts: readonly string[];
  run: TraceBacktestRun;
  noun: string;
  canViewCost: boolean;
  onRetry: () => void;
}) {
  const disagreeing = useDisagreeing();
  if (run.status === "failed") {
    return (
      <BacktestNotice
        status="error"
        words={backtestFailureWordsOf(run.error)}
        onRetry={onRetry}
        testId="backtest-failed"
      />
    );
  }
  if (run.status === "idle") return null;
  const { result } = run;
  const isRunning = run.status === "running";
  if (result === undefined) {
    return (
      <VStack align="stretch" gap={1.5} data-testid="backtest-running">
        {Array.from({ length: 3 }, (_unused, index) => (
          <Skeleton key={index} height="40px" borderRadius="md" />
        ))}
      </VStack>
    );
  }
  const cutNote = testCutNoteOf(result.cutToDays) ?? "";
  const checkedWords = testCheckedWordsOf({
    listed: result.traces.length,
    checkedMatches: result.checkedMatches,
  });
  if (result.traces.length === 0) {
    return (
      <Text textStyle="xs" color="fg.muted" data-testid="backtest-empty">
        {[`${checkedWords ?? "No trace in this range matches the query"}.`, cutNote]
          .filter(Boolean)
          .join(" ")}
      </Text>
    );
  }
  const listed = result.traces.length;
  const notRun = listed - result.rows.length;
  const again = result.stoppedBy === undefined ? " Run the backtest again." : "";
  const show = disagreeing({ rows: result.rows });
  const notes = [
    isRunning ? `${result.rows.length} of ${listed} ${noun} judged so far.` : "",
    checkedWords ? `${checkedWords}.` : "",
    !isRunning && result.hasMore && !checkedWords
      ? `Ran on the latest ${listed} ${noun} the query matched.`
      : "",
    !isRunning && notRun > 0 ? `${notRun} of them did not run.${again}` : "",
    cutNote,
    result.hasLateCosts ? "Some calls ran out of time." : "",
    canViewCost && result.totalCostUsd !== null ? `Cost ${USD.format(result.totalCostUsd)}.` : "",
  ].filter((note) => note !== "");
  return (
    <VStack align="stretch" gap={2}>
      <StoppedByBudget error={result.stoppedBy} />
      {show.control}
      <TraceBacktestRows
        result={show.isOnly ? disagreeingTracesOf(result) : result}
        isRunning={isRunning}
        filterTexts={filterTexts}
      />
      {notes.length > 0 && (
        <Text textStyle="xs" color="fg.muted" data-testid="backtest-notes">
          {notes.join(" ")}
        </Text>
      )}
    </VStack>
  );
}

/** The past traces source's run, range and count, held by the pane as the dataset's picks are. */
function useTracesSource({ projectId }: { projectId: string }) {
  const backtest = useOnlineEvaluationTraceBacktest({ projectId });
  const [range, setRange] = useState<TestRange>(LAST_SEVEN_DAYS);
  const [count, setCount] = useState<TestCount>(BACKTEST_ROW_LIMIT);
  return { backtest, range, setRange, count, setCount };
}

function TracesBacktest({
  projectId,
  draft,
  blockedReason,
  canViewCost,
  monitorId,
  estimate,
  noun = "traces",
  source,
  background,
}: BacktestPaneProps & {
  source: ReturnType<typeof useTracesSource>;
  background: BackgroundBacktest;
}) {
  const { backtest, range, setRange, count, setCount } = source;
  // An unreadable custom range blocks the run, so the fallback window is never sent.
  const window = testWindowOf(range) ?? { days: 7 };
  const request = { draft, window, limit: count, monitorId };
  const input: BackgroundBacktestInput = {
    draft: testDraftOf(draft),
    source: { kind: "traces", window, limit: count },
  };
  const waiting = blockedReason ?? testRangeIssueOf(range);
  const run = backtest.runFor(request);
  const start = () => void backtest.start(request);
  const done = run.status === "done" || run.status === "running" ? run.result : undefined;
  const cost = testCostWordsOf({ count, costPerCallUsd: estimate?.costPerCallUsd });
  const agreement = done === undefined ? "" : traceAgreementLineOf(done);
  const tally = done === undefined ? "" : verdictTallyLineOf(done.rows);
  const plan = cost === "" ? "" : `Costs ${cost} to run.`;
  const status = waiting ?? (agreement || tally || plan);
  return (
    <VStack align="stretch" gap={2.5}>
      <HStack justify="space-between" gap={2}>
        <TestRangeControls
          range={range}
          onRangeChange={setRange}
          count={count}
          counts={BACKTEST_COUNTS}
          onCountChange={setCount}
          noun={noun}
        />
        <RunBacktest
          background={background}
          input={input}
          size={count}
          isAtMost
          noun={noun}
          estimate={estimate}
          isRunning={run.status === "running"}
          isBlocked={waiting !== undefined}
          onRun={start}
          onBackgroundRun={backtest.clear}
        />
      </HStack>
      <VStack align="stretch" gap={0.5}>
        <Text
          textStyle="xs"
          color={agreement === "" ? "fg.muted" : "fg"}
          fontWeight={agreement === "" ? "normal" : "semibold"}
          data-testid={agreement === "" ? "backtest-waiting" : "backtest-agreement"}
        >
          {status}
        </Text>
        {agreement !== "" && tally !== "" && (
          <Text textStyle="xs" color="fg.muted" data-testid="backtest-tally">
            {tally}
          </Text>
        )}
      </VStack>
      <BackgroundResult
        background={background}
        input={input}
        projectId={projectId}
        noun={noun}
        canViewCost={canViewCost}
      />
      <TraceRunResult
        run={run}
        noun={noun}
        canViewCost={canViewCost}
        onRetry={start}
        filterTexts={filterTextsOf(draft.statement)}
      />
    </VStack>
  );
}

export function BacktestPane(props: BacktestPaneProps) {
  const [picked, setPicked] = useState<BacktestSource | undefined>(undefined);
  const { projectId, monitorId } = props;
  const found = useBackgroundBacktest({ projectId, monitorId });
  const background: BackgroundBacktest = {
    ...found,
    // The source a run is started from stays open, whatever an earlier run was over.
    start: (input, onStarted) => {
      setPicked(input.source.kind);
      found.start(input, onStarted);
    },
    leave: (kind) => {
      setPicked(kind);
      found.leave(kind);
    },
  };
  // A background run found again opens on what it runs over.
  const source = picked ?? background.run?.source ?? "traces";
  const traces = useTracesSource(props);
  const dataset = useDatasetSource(props);
  return (
    <VStack align="stretch" gap={3} data-testid="backtest">
      <SegmentedControl
        size="xs"
        aria-label="Backtest source"
        items={SOURCES}
        value={source}
        onValueChange={({ value }) => setPicked(value === "dataset" ? "dataset" : "traces")}
      />
      {source === "traces" ? (
        <TracesBacktest {...props} source={traces} background={background} />
      ) : (
        <DatasetBacktest {...props} source={dataset} background={background} />
      )}
    </VStack>
  );
}
