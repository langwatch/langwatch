/**
 * Test it on an evaluator's page: rows from traces, an online evaluation's query, a dataset or
 * typed, judged by the evaluator as it stands on screen. Every cell can be edited.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import {
  Alert,
  Box,
  Button,
  Heading,
  HStack,
  IconButton,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { HandledErrorAlert } from "@langwatch/error-views";
import { Maximize2, Minimize2, Play } from "lucide-react";
import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";

import type { SharedQuery } from "../../behavior/use-evaluator-form.ts";
import { useJudgeTest } from "../../behavior/use-judge-test.ts";
import { useBacktestDatasets } from "../../behavior/use-online-evaluation-backtest.ts";
import { judgeTestDraftOf } from "../../behavior/use-online-evaluation-test.ts";
import {
  isEmptyRow,
  type JudgeTestRow,
  type RowEdits,
  sentRowOf,
  withRowEdit,
  withRowEdits,
} from "../../model/judge-test-rows.ts";
import {
  datasetSourceOf,
  monitorSourceOf,
  TRACES_SOURCE,
  TYPED_ROWS,
  TYPED_SOURCE,
} from "../../model/judge-test-source.ts";
import { type VerdictReading, verdictReadingOf } from "../../model/judge-verdict.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import type { EditOrigin } from "../../model/online-evaluation-edit.ts";
import type { JudgeDraft, JudgeWrite } from "../../model/online-evaluation-judge.ts";
import type { TemplateStart } from "../../model/online-evaluation-templates.ts";
import { testCostWordsOf } from "../../model/online-evaluation-test-range.ts";
import { JudgeTestRowDetails } from "../blocks/judge-test-row-details.tsx";
import { JudgeTestSourceMenu } from "../blocks/judge-test-source-menu.tsx";
import { JudgeTestSummary } from "../blocks/judge-test-summary.tsx";
import { type AnsweredRow, JudgeTestTable } from "../blocks/judge-test-table.tsx";
import { DatasetSource, QuerySource, type RowsView } from "./judge-test-sources.tsx";

/** What the member changed on one source's rows: cells, and rows of their own under it. */
type SourceEdits = Readonly<{ edits: RowEdits; added: readonly JudgeTestRow[] }>;

const blankRow = (id: string): JudgeTestRow => ({ id, values: {}, expected: "", isTyped: true });

/** Typed rows open on a few blank ones; every other source has none of its own. */
function startEditsOf(source: string): SourceEdits {
  const count = source === TYPED_SOURCE ? TYPED_ROWS : 0;
  const added = Array.from({ length: count }, (_, index) => blankRow(`typed-${index}`));
  return { edits: {}, added };
}

const TYPED_VIEW: RowsView = {
  status: "ready",
  retry: () => undefined,
  failedWords: "",
  rows: [],
  hasExpected: true,
  columnSource: () => null,
};

/** The edits of every source, kept while another one shows. */
function useSourceEdits(source: string) {
  const [bySource, setBySource] = useState<Readonly<Record<string, SourceEdits>>>({});
  const [nextId, setNextId] = useState(0);
  const held = bySource[source] ?? startEditsOf(source);
  const write = (change: (current: SourceEdits) => SourceEdits) =>
    setBySource((all) => ({ ...all, [source]: change(all[source] ?? startEditsOf(source)) }));
  return {
    ...held,
    edit: (cell: { rowId: string; variable?: string; text: string }) =>
      write((current) => ({ ...current, edits: withRowEdit({ edits: current.edits, ...cell }) })),
    add: () => {
      setNextId(nextId + 1);
      write((current) => ({
        ...current,
        added: [...current.added, blankRow(`added-${nextId}`)],
      }));
    },
    remove: (rowId: string) =>
      write((current) => ({
        ...current,
        added: current.added.filter(({ id }) => id !== rowId),
      })),
  };
}

function RunButton({
  onRun,
  isRunning,
  hasAnswers,
  blockedReason,
  isDisabled,
}: {
  onRun: () => void;
  isRunning: boolean;
  hasAnswers: boolean;
  blockedReason: string | undefined;
  isDisabled: boolean;
}) {
  return (
    <Button
      size="xs"
      colorPalette="orange"
      onClick={onRun}
      loading={isRunning}
      disabled={isDisabled || blockedReason !== undefined}
      aria-describedby={blockedReason === undefined ? undefined : "judge-test-blocked"}
      data-testid="judge-test-run"
    >
      <Play size={12} /> {hasAnswers ? "Run again" : "Run"}
    </Button>
  );
}

/** What stands between the member and a run or its rows. */
function TestNotices({
  view,
  blockedReason,
  error,
  onRun,
}: {
  view: RowsView;
  blockedReason: string | undefined;
  error: unknown;
  onRun: () => void;
}) {
  return (
    <>
      {blockedReason !== undefined && (
        <Text
          id="judge-test-blocked"
          textStyle="xs"
          color="fg.muted"
          data-testid="judge-test-blocked"
        >
          {blockedReason}
        </Text>
      )}
      {view.issue !== undefined && (
        <Text textStyle="xs" color="fg.error" role="alert">
          {view.issue}
        </Text>
      )}
      {error !== undefined && (
        <HandledErrorAlert error={error} fallbackTitle="Couldn't run the test." onRetry={onRun} />
      )}
      {view.status === "failed" && (
        <Alert.Root status="error" size="sm" data-testid="judge-test-rows-failed">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{view.failedWords}</Alert.Title>
          </Alert.Content>
          <Button size="xs" variant="outline" onClick={view.retry}>
            Retry
          </Button>
        </Alert.Root>
      )}
    </>
  );
}

/** "10 rows · about $0.02 to run", for the rows a run would send. */
function planWordsOf({
  count,
  costPerCallUsd,
}: {
  count: number;
  costPerCallUsd: number | undefined;
}): string {
  if (count === 0) return "";
  const cost = testCostWordsOf({ count, costPerCallUsd });
  const rows = `${count} ${count === 1 ? "row" : "rows"}`;
  return cost === "" ? rows : `${rows} · ${cost} to run`;
}

type JudgeTestPanelProps = Readonly<{
  projectId: string;
  judge: JudgeDraft;
  write: JudgeWrite;
  variables: readonly string[];
  /** What keeps the judge from running, such as an empty prompt. */
  blockedReason: string | undefined;
  /** The online evaluations running it whose query Test it can read. */
  evaluations: readonly EditOrigin[];
  start: TemplateStart | undefined;
  /** The evaluations whose query was changed here and is not saved. */
  changedIds: readonly string[];
  onQuery: (query: SharedQuery) => void;
  /** What one judged row is expected to cost, once known. */
  costPerCallUsd: number | undefined;
  isWide: boolean;
  onWideChange: (isWide: boolean) => void;
}>;

export function JudgeTestPanel({
  projectId,
  judge,
  write,
  variables,
  blockedReason,
  evaluations,
  start,
  changedIds,
  onQuery,
  costPerCallUsd,
  isWide,
  onWideChange,
}: JudgeTestPanelProps) {
  const host = useMonitorHost();
  const datasets = useBacktestDatasets({ projectId });
  const test = useJudgeTest({ projectId });
  const [first] = evaluations;
  const [picked, setPicked] = useState(first ? monitorSourceOf(first.monitor.id) : TRACES_SOURCE);
  // A source once read stays mounted, so what was changed on it is there when it is picked again.
  const [visited, setVisited] = useState<readonly string[]>([picked]);
  const [openRowId, setOpenRowId] = useState<string | undefined>(undefined);
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  const known = [
    TYPED_SOURCE,
    ...evaluations.map(({ monitor }) => monitorSourceOf(monitor.id)),
    ...datasets.datasets.map(({ id }) => datasetSourceOf(id)),
  ];
  const source = known.includes(picked) ? picked : TRACES_SOURCE;
  const rowEdits = useSourceEdits(source);
  const draft = judgeTestDraftOf(write);
  const reading = verdictReadingOf(judge);

  const pick = (next: string) => {
    setPicked(next);
    setVisited((held) => (held.includes(next) ? held : [...held, next]));
    setOpenRowId(undefined);
  };
  const isMounted = (key: string) => key === source || visited.includes(key);
  const openTrace = ({ traceId, conversationId }: JudgeTestRow) =>
    traceId === undefined
      ? undefined
      : () =>
          host.openOverlay({
            drawer: "traceV2Details",
            params: {
              traceId,
              ...(conversationId === undefined ? {} : { mode: "conversation" }),
            },
          });

  const drawRows = (view: RowsView) => {
    const rows = withRowEdits({ rows: [...view.rows, ...rowEdits.added], edits: rowEdits.edits });
    const answered = rows.map((row): AnsweredRow => ({
      row,
      answer: test.answerOf({ draft, sent: sentRowOf({ row, variables }) }),
      isRunning: test.running.has(row.id),
    }));
    const runnable = rows.filter((row) => !isEmptyRow({ row, variables }));
    const run = (only: readonly JudgeTestRow[]) =>
      void test.run({ draft, rows: only.map((row) => sentRowOf({ row, variables })) });
    const runAll = () => run(runnable);
    const standing = answered.flatMap(({ answer }) => (answer && !answer.isStale ? [answer] : []));
    const openAt = answered.findIndex(({ row }) => row.id === openRowId);
    const opened = answered[openAt];
    return (
      <>
        {toolbar &&
          createPortal(
            <>
              {view.controls}
              <RunButton
                onRun={runAll}
                isRunning={test.isRunning}
                hasAnswers={answered.some(({ answer }) => answer !== undefined)}
                blockedReason={blockedReason}
                isDisabled={runnable.length === 0}
              />
            </>,
            toolbar,
          )}
        <TestNotices view={view} blockedReason={blockedReason} error={test.error} onRun={runAll} />
        {opened ? (
          <JudgeTestRowDetails
            answered={opened}
            position={openAt + 1}
            total={answered.length}
            variables={variables}
            reading={reading}
            runBlocked={blockedReason !== undefined || isEmptyRow({ row: opened.row, variables })}
            onStep={(by) => setOpenRowId(answered[openAt + by]?.row.id)}
            onClose={() => setOpenRowId(undefined)}
            onRun={() => run([opened.row])}
            onOpenTrace={openTrace(opened.row)}
          />
        ) : (
          <RowsTable
            view={view}
            answered={answered}
            variables={variables}
            reading={reading}
            edits={rowEdits}
            onOpen={setOpenRowId}
            summary={
              <JudgeTestSummary
                answers={standing}
                reading={reading}
                totals={test.totals}
                planWords={planWordsOf({ count: runnable.length, costPerCallUsd })}
              />
            }
          />
        )}
      </>
    );
  };

  return (
    <VStack as="section" aria-label="Test it" align="stretch" gap={3} data-testid="judge-test">
      <HStack gap={2} minHeight="28px">
        <Heading as="h2" textStyle="sm" fontWeight="semibold" flexShrink={0}>
          Test it
        </Heading>
        <HStack ref={setToolbar} flex={1} minWidth={0} gap={2} justify="flex-end" flexWrap="wrap" />
        <IconButton
          size="xs"
          variant="ghost"
          color="fg.muted"
          aria-label={isWide ? "Show How to judge" : "Hide How to judge"}
          onClick={() => onWideChange(!isWide)}
          display={{ base: "none", lg: "inline-flex" }}
        >
          {isWide ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </IconButton>
      </HStack>
      <JudgeTestSourceMenu
        source={source}
        onPick={pick}
        evaluations={evaluations.map(({ monitor }) => ({ id: monitor.id, name: monitor.name }))}
        datasets={datasets.datasets}
        retryDatasets={datasets.isError ? datasets.retry : undefined}
      />
      {isMounted(TRACES_SOURCE) && (
        <QuerySource
          projectId={projectId}
          start={start}
          judge={judge}
          variables={variables}
          isShown={source === TRACES_SOURCE}
        >
          {drawRows}
        </QuerySource>
      )}
      {evaluations
        .filter(({ monitor }) => isMounted(monitorSourceOf(monitor.id)))
        .map((origin) => (
          <QuerySource
            key={origin.monitor.id}
            projectId={projectId}
            origin={origin}
            judge={judge}
            variables={variables}
            isShown={source === monitorSourceOf(origin.monitor.id)}
            isSharedChanged={changedIds.includes(origin.monitor.id)}
            onQuery={onQuery}
          >
            {drawRows}
          </QuerySource>
        ))}
      {datasets.datasets
        .filter(({ id }) => isMounted(datasetSourceOf(id)))
        .map((dataset) => (
          <DatasetSource
            key={dataset.id}
            projectId={projectId}
            dataset={dataset}
            variables={variables}
            isShown={source === datasetSourceOf(dataset.id)}
          >
            {drawRows}
          </DatasetSource>
        ))}
      {source === TYPED_SOURCE && drawRows(TYPED_VIEW)}
    </VStack>
  );
}

/** The query, the line over the table and the table itself. */
function RowsTable({
  view,
  answered,
  variables,
  reading,
  edits,
  onOpen,
  summary,
}: {
  view: RowsView;
  answered: readonly AnsweredRow[];
  variables: readonly string[];
  reading: VerdictReading;
  edits: ReturnType<typeof useSourceEdits>;
  onOpen: (rowId: string) => void;
  summary: ReactNode;
}) {
  const isEmpty = view.status === "ready" && answered.length === 0;
  return (
    <>
      {view.query}
      {summary}
      {isEmpty && view.emptyWords !== undefined && (
        <Box textStyle="sm" color="fg.muted" data-testid="judge-test-empty">
          {view.emptyWords}
        </Box>
      )}
      <JudgeTestTable
        rows={answered}
        variables={variables}
        columnSource={view.columnSource}
        expectedSource={view.expectedSource}
        hasExpected={view.hasExpected}
        reading={reading}
        isLoading={view.status === "loading"}
        onEdit={edits.edit}
        onOpen={onOpen}
        onAdd={edits.add}
        onRemove={edits.remove}
      />
    </>
  );
}
