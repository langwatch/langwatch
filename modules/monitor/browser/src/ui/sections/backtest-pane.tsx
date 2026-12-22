/**
 * The Backtest tab of Test it: the unsaved draft run on a dataset's first rows, each variable read
 * from a picked column, every verdict set beside the expected column and the agreement counted.
 * A saved trace search cannot be a source yet, and the pane says so.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import {
  Alert,
  Badge,
  Box,
  Button,
  Grid,
  HStack,
  NativeSelect,
  Skeleton,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import type { OnlineEvaluationBacktestRow } from "@langwatch/evaluation-contract";
import { ArrowRight, Play } from "lucide-react";
import { useState } from "react";

import {
  type BacktestDataset,
  type BacktestRun,
  useBacktestDatasets,
  useOnlineEvaluationBacktest,
} from "../../behavior/use-online-evaluation-backtest.ts";
import type { StartInput } from "../../behavior/use-online-evaluation-test.ts";
import {
  agreementLineOf,
  backtestFailureWordsOf,
  backtestRowTitleOf,
  backtestVerdictWordsOf,
  backtestWaitingWordsOf,
  type BacktestSource,
  columnsForDataset,
} from "../../model/online-evaluation-backtest.ts";

const SOURCES = [
  { value: "dataset", label: "Dataset" },
  { value: "traces", label: "Searched traces" },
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
  /** Why the draft cannot be run, shared with Your traces. */
  blockedReason: string | undefined;
  canViewCost: boolean;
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
  columns,
  expectedColumn,
  onPick,
  onPickExpected,
}: {
  dataset: BacktestDataset;
  variables: readonly string[];
  columns: Readonly<Record<string, string>>;
  expectedColumn: string;
  onPick: (variable: string, column: string) => void;
  onPickExpected: (column: string) => void;
}) {
  return (
    <VStack align="stretch" gap={1.5} data-testid="backtest-mapping">
      <Text textStyle="xs" color="fg.muted">
        A dataset row has no trace. Point each variable at a column.
      </Text>
      <Grid templateColumns="minmax(0, 0.8fr) auto minmax(0, 1fr)" gap={2} alignItems="center">
        {variables.map((variable) => (
          <Box key={variable} display="contents">
            <VariableLabel name={variable} />
            <ArrowRight size={14} aria-hidden />
            <ColumnSelect
              label={`Column for ${variable}`}
              value={columns[variable] ?? ""}
              columns={dataset.columns}
              emptyOption="Pick a column"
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

function agreementTone(row: OnlineEvaluationBacktestRow): "green" | "red" | "gray" {
  if (row.status === "error") return "red";
  if (row.agrees === null) return "gray";
  return row.agrees ? "green" : "red";
}

function BacktestRows({ rows }: { rows: readonly OnlineEvaluationBacktestRow[] }) {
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
      {rows.map((row) => (
        <HStack
          key={row.rowId}
          gap={2}
          paddingX={3}
          paddingY={2}
          borderBottomWidth="1px"
          borderColor="border.muted"
          _last={{ borderBottomWidth: 0 }}
          data-testid={`backtest-row-${row.rowId}`}
        >
          <Box flex={1} minWidth={0}>
            <Text textStyle="sm" fontWeight="medium" truncate>
              {backtestRowTitleOf(row)}
            </Text>
            {row.status !== "processed" && row.details && (
              <Text textStyle="xs" color="fg.muted" truncate>
                {row.details}
              </Text>
            )}
          </Box>
          {row.expected !== null && (
            <Text textStyle="xs" color="fg.muted" flexShrink={0}>
              expected {row.expected}
            </Text>
          )}
          <Badge
            colorPalette={agreementTone(row)}
            variant={row.agrees === false ? "outline" : "subtle"}
            flexShrink={0}
            data-testid="backtest-verdict"
          >
            {backtestVerdictWordsOf(row)}
          </Badge>
        </HStack>
      ))}
    </VStack>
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
  if (run.status === "running") {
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
      <Alert.Root status="error" size="sm" data-testid="backtest-failed">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>{backtestFailureWordsOf(run.error)}</Alert.Title>
        </Alert.Content>
        <Button size="xs" variant="outline" onClick={onRetry}>
          Retry
        </Button>
      </Alert.Root>
    );
  }
  if (run.status !== "done") return null;
  const { result } = run;
  if (result.rows.length === 0) {
    return (
      <Text textStyle="xs" color="fg.muted" data-testid="backtest-empty">
        This dataset has no rows.
      </Text>
    );
  }
  const notes = [
    result.rowCount > result.rows.length
      ? `Ran on the first ${result.rows.length} of ${result.rowCount} rows.`
      : "",
    expectedColumn !== "" && result.agreement.compared === 0
      ? `No verdict could be compared with ${expectedColumn}.`
      : "",
    canViewCost && result.totalCostUsd !== null ? `Cost ${USD.format(result.totalCostUsd)}.` : "",
  ].filter((note) => note !== "");
  return (
    <VStack align="stretch" gap={2}>
      <BacktestRows rows={result.rows} />
      {notes.length > 0 && (
        <Text textStyle="xs" color="fg.muted" data-testid="backtest-notes">
          {notes.join(" ")}
        </Text>
      )}
    </VStack>
  );
}

function DatasetBacktest({
  projectId,
  draft,
  variables,
  blockedReason,
  canViewCost,
}: BacktestPaneProps) {
  const listed = useBacktestDatasets({ projectId });
  const backtest = useOnlineEvaluationBacktest({ projectId });
  const [datasetId, setDatasetId] = useState("");
  const [picked, setPicked] = useState<Readonly<Record<string, string>>>({});
  const [expectedColumn, setExpectedColumn] = useState("");
  const dataset = listed.datasets.find((one) => one.id === datasetId);
  const columns = dataset ? columnsForDataset({ variables, columns: dataset.columns, picked }) : {};
  const expected = dataset?.columns.includes(expectedColumn) ? expectedColumn : "";
  const request = { draft, datasetId, columns, expectedColumn: expected };
  const run = backtest.runFor(request);
  const waiting = blockedReason ?? backtestWaitingWordsOf({ datasetId, variables, columns });
  const agreement =
    run.status === "done" ? agreementLineOf({ result: run.result, expectedColumn: expected }) : "";
  const start = () => void backtest.start(request);

  if (listed.isLoading) return <Skeleton height="32px" borderRadius="md" />;
  if (listed.isError) {
    return (
      <Alert.Root status="error" size="sm" data-testid="backtest-datasets-failed">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>Couldn't list the project's datasets.</Alert.Title>
        </Alert.Content>
        <Button size="xs" variant="outline" onClick={listed.retry}>
          Retry
        </Button>
      </Alert.Root>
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
          onChange={(event) => setDatasetId(event.target.value)}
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
          columns={columns}
          expectedColumn={expected}
          onPick={(variable, column) => setPicked({ ...columns, [variable]: column })}
          onPickExpected={setExpectedColumn}
        />
      )}
      <HStack justify="space-between" gap={2} minHeight="32px">
        <Text
          textStyle="xs"
          color={agreement === "" ? "fg.muted" : "fg"}
          fontWeight={agreement === "" ? "normal" : "semibold"}
          data-testid={agreement === "" ? "backtest-waiting" : "backtest-agreement"}
        >
          {agreement === "" ? waiting : agreement}
        </Text>
        <Button
          size="xs"
          variant="outline"
          bg="bg.panel"
          flexShrink={0}
          onClick={start}
          loading={run.status === "running"}
          disabled={waiting !== ""}
          data-testid="run-backtest"
        >
          <Play size={12} /> Run backtest
        </Button>
      </HStack>
      <RunResult run={run} expectedColumn={expected} canViewCost={canViewCost} onRetry={start} />
    </VStack>
  );
}

export function BacktestPane(props: BacktestPaneProps) {
  const [source, setSource] = useState<BacktestSource>("dataset");
  return (
    <VStack align="stretch" gap={3} data-testid="backtest">
      <SegmentedControl
        size="xs"
        aria-label="Backtest source"
        items={SOURCES}
        value={source}
        onValueChange={({ value }) => setSource(value === "traces" ? "traces" : "dataset")}
      />
      {source === "traces" ? (
        <Text textStyle="xs" color="fg.muted" data-testid="backtest-traces-unavailable">
          Running the judge on a saved trace search is not available yet. Pick a dataset, or use
          Your traces to run it on recent traces the query matches.
        </Text>
      ) : (
        <DatasetBacktest {...props} />
      )}
    </VStack>
  );
}
