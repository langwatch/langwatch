import { Box, HStack, Text, VStack } from "@langwatch/design-system/primitives";
/**
 * Where Test it's rows come from on an evaluator's page: a query over traces, the member's own or
 * an online evaluation's, or a dataset. Each reads its rows and hands them to the table to draw.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import type { StatementEditorTabs } from "@langwatch/design-system/statement-editor";
import {
  type JudgeDraft,
  printSpanOutput,
  sentenceReadingOf,
  unreadVariablesOf,
  variableSourcesFor,
} from "@langwatch/monitor-contract/draft";
import { useEffect, useState, type ComponentProps, type ReactNode } from "react";

import {
  useLangyEdit,
  type LangyEdit,
  type SavedStatement,
} from "../../behavior/langy/use-langy-edit.ts";
import { useDatasetRows, type DatasetPicks } from "../../behavior/use-dataset-rows.ts";
import { sharedQueryOf, type SharedQuery } from "../../behavior/use-evaluator-form.ts";
import type { BacktestDataset } from "../../behavior/use-online-evaluation-backtest.ts";
import { type QueryRows, type RowsStatus, useQueryRows } from "../../behavior/use-query-rows.ts";
import {
  UpstreamEvaluationsProvider,
  useUpstreamEvaluationChoices,
} from "../../behavior/use-upstream-evaluations.ts";
import type { JudgeTestRow } from "../../model/judge-test-rows.ts";
import type { JudgeTestWork } from "../../model/judge-test-work.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import type { EditOrigin } from "../../model/online-evaluation-edit.ts";
import {
  areConditionsUnreadable,
  conditionsApplyOf,
  hasKeptConditions,
  keptConditionsOf,
} from "../../model/online-evaluation-preconditions.ts";
import { formatCount } from "../../model/online-evaluation-results-words.ts";
import type { TemplateStart } from "../../model/online-evaluation-templates.ts";
import type { TestCount } from "../../model/online-evaluation-test-range.ts";
import { ColumnMenu } from "../blocks/column-menu.tsx";
import { OnlyWhenSummary } from "../blocks/only-when-conditions.tsx";
import { TestCountSelect, TestRangeControls } from "../blocks/test-range-controls.tsx";
import { VariableMenu } from "../blocks/variable-menu.tsx";
import { SourceTrigger } from "../elements/source-trigger.tsx";
import { TemplateSpanPicker } from "./template-span-picker.tsx";
import { WhatToEvaluateSection } from "./what-to-evaluate.tsx";

/** One source as Test it draws it. */
export type RowsView = Readonly<{
  status: RowsStatus;
  retry: () => void;
  /** Said when the rows could not be read. */
  failedWords: string;
  rows: readonly JudgeTestRow[];
  /** Said when there are none. */
  emptyWords?: string | undefined;
  /** Why no row can be read, such as a range that ends before it starts. */
  issue?: string | undefined;
  /** The range and the number of rows, beside Run. */
  controls?: ReactNode;
  /** The query the rows are read with. */
  query?: ReactNode;
  /** Whether a row can hold an expected answer. */
  hasExpected: boolean;
  expectedSource?: ReactNode;
  columnSource: (variable: string) => ReactNode;
}>;

type StatementTabs = ComponentProps<typeof StatementEditorTabs>;

const queryFrame: NonNullable<StatementTabs["renderFrame"]> = ({ tabs, body }) => (
  <VStack align="stretch" gap={2}>
    {body}
    <HStack justify="flex-end">{tabs}</HStack>
  </VStack>
);

/** What the query reads as a variable, picked from the level's fields. */
function QueryField({ name, query }: { name: string; query: QueryRows }) {
  const field = query.fieldOf(name);
  const { what } = query;
  if (!what.isEditableInWords) {
    return (
      <Text textStyle="xs" fontWeight="normal" color="fg.muted" truncate>
        {field === undefined ? "Not in the query" : `from ${field}`}
      </Text>
    );
  }
  return (
    <VariableMenu
      level={what.level}
      sources={query.mappingSources}
      onPick={(key) => {
        const source = variableSourcesFor(what.level).find((option) => option.key === key);
        if (source) query.readAs(name, source.expression);
      }}
      onPickSpanOutput={(words) => query.readAs(name, printSpanOutput(words))}
      onPickMapping={(mapping) => query.readMapping(name, mapping)}
      trigger={
        <SourceTrigger
          source={field}
          missing="Pick a field"
          aria-label={`Field for ${name}`}
          data-testid={`judge-test-field-${name}`}
        />
      }
    />
  );
}

/** The conditions an online evaluation puts on top of its query; its own editor changes them. */
function SharedConditions({ origin, isBatch }: { origin: EditOrigin; isBatch: boolean }) {
  const { projectSlug } = useMonitorHost().scope();
  const kept = keptConditionsOf(origin);
  const isUnreadable = areConditionsUnreadable(origin);
  if (!hasKeptConditions(kept) && !isUnreadable) return null;
  const { id, name } = origin.monitor;
  return (
    <OnlyWhenSummary
      kept={kept}
      isUnreadable={isUnreadable}
      apply={conditionsApplyOf({ origin, isBatch })}
      evaluationName={name}
      editHref={`/${projectSlug}/online-evaluations/${encodeURIComponent(id)}/edit`}
    />
  );
}

function QueryCard({
  projectId,
  origin,
  query,
  judge,
  start,
  isSharedChanged,
  langy,
  onReadVariable,
}: {
  projectId: string;
  /** The online evaluation whose query it is; absent for the member's own. */
  origin: EditOrigin | undefined;
  query: QueryRows;
  judge: JudgeDraft;
  start: TemplateStart | undefined;
  isSharedChanged: boolean;
  langy: LangyEdit;
  onReadVariable: (name: string) => void;
}) {
  const { what } = query;
  return (
    <Box
      borderWidth="1px"
      borderColor={isSharedChanged ? "orange.solid" : "border"}
      borderRadius="lg"
      bg="bg.panel"
      paddingX={3}
      paddingY={2.5}
      data-testid="judge-test-query"
    >
      {start && <TemplateSpanPicker projectId={projectId} start={start} what={what} />}
      <WhatToEvaluateSection
        what={what}
        reading={sentenceReadingOf(judge)}
        unreadNames={unreadVariablesOf({
          judge,
          variables: what.parts.variables.map(({ name }) => name),
        })}
        onReadVariable={onReadVariable}
        langy={langy}
        renderFrame={queryFrame}
      />
      {origin && <SharedConditions origin={origin} isBatch={what.isBatch} />}
      {isSharedChanged && (
        <Text textStyle="xs" color="orange.fg" marginTop={2} data-testid="shared-query-changed">
          Saving also changes the online evaluation.
        </Text>
      )}
    </Box>
  );
}

/**
 * The rows a query matches. It stays mounted while another source or a row shows, so an edited
 * query and Langy's change to it are kept; an online evaluation's own is reported up, as Save
 * writes it back.
 */
export function QuerySource({
  projectId,
  evaluatorId,
  origin,
  start,
  own,
  onOwnQuery,
  judge,
  variables,
  isShown,
  isSharedChanged = false,
  saved,
  onQuery,
  onReadVariable,
  children,
}: {
  projectId: string;
  /** The evaluator tested; absent until it is saved. */
  evaluatorId: string | undefined;
  /** The online evaluation whose query it is; absent for the member's own. */
  origin?: EditOrigin | undefined;
  start?: TemplateStart | undefined;
  /** The member's own query as they left it on the page before this one. */
  own?: JudgeTestWork["query"];
  onOwnQuery?: (query: NonNullable<JudgeTestWork["query"]>) => void;
  judge: JudgeDraft;
  variables: readonly string[];
  isShown: boolean;
  isSharedChanged?: boolean;
  /** The online evaluation's query as this page last saved it; absent while it did not. */
  saved?: SavedStatement | undefined;
  onQuery?: (query: SharedQuery) => void;
  /** Writes a variable of the query into the judge's prompt. */
  onReadVariable: (name: string) => void;
  children: (view: RowsView) => ReactNode;
}) {
  const query = useQueryRows({ projectId, evaluatorId, origin, start, own, variables, isShown });
  const upstream = useUpstreamEvaluationChoices({ projectId, monitorId: origin?.monitor.id });
  const { what, picks } = query;
  const langy = useLangyEdit({ what, held: query.held, firstTab: "plain", saved });
  const [opened] = useState(() => origin && sharedQueryOf({ origin, what }));
  useEffect(() => {
    if (origin) onQuery?.(sharedQueryOf({ origin, what, opened }));
    else onOwnQuery?.({ statement: what.statement, level: what.savedLevel });
  });
  if (!isShown) return null;
  return (
    <UpstreamEvaluationsProvider value={upstream}>
      {children({
        status: query.status,
        retry: query.retry,
        failedWords: "Couldn't read the rows.",
        rows: query.rows,
        emptyWords: query.emptyWords,
        issue: picks.issue,
        hasExpected: false,
        controls: (
          <TestRangeControls
            range={picks.range}
            onRangeChange={picks.setRange}
            count={picks.count}
            onCountChange={picks.setCount}
            hasLatestBatch={what.isBatch}
            noun={what.level === "conversation" ? "conversations" : "traces"}
          />
        ),
        query: (
          <QueryCard
            projectId={projectId}
            origin={origin}
            query={query}
            judge={judge}
            start={start}
            isSharedChanged={isSharedChanged}
            langy={langy}
            onReadVariable={onReadVariable}
          />
        ),
        columnSource: (name) => <QueryField name={name} query={query} />,
      })}
    </UpstreamEvaluationsProvider>
  );
}

/** "10 of 5,000 rows", when the dataset has more than are shown. */
function RowsOfDataset({ shown, total }: { shown: number; total: number | undefined }) {
  if (total === undefined || total <= shown) return null;
  return (
    <Text textStyle="xs" color="fg.muted" whiteSpace="nowrap" data-testid="judge-test-row-total">
      {formatCount(shown)} of {formatCount(total)} rows
    </Text>
  );
}

/** A dataset's first rows, each variable read from a column of it. */
export function DatasetSource({
  projectId,
  dataset,
  variables,
  isShown,
  children,
}: {
  projectId: string;
  dataset: BacktestDataset;
  variables: readonly string[];
  isShown: boolean;
  children: (view: RowsView) => ReactNode;
}) {
  const [picks, setPicks] = useState<DatasetPicks>({ columns: {} });
  const [count, setCount] = useState<TestCount>(10);
  const read = useDatasetRows({ projectId, dataset, variables, picks, limit: count });
  if (!isShown) return null;
  return children({
    status: read.status,
    retry: read.retry,
    failedWords: "Couldn't read the dataset.",
    rows: read.rows,
    emptyWords: "This dataset has no rows.",
    hasExpected: true,
    controls: (
      <HStack gap={2}>
        <RowsOfDataset shown={read.rows.length} total={read.total} />
        <TestCountSelect count={count} onChange={setCount} noun="rows" />
      </HStack>
    ),
    columnSource: (name) => (
      <ColumnMenu
        value={read.columns[name] ?? ""}
        columns={dataset.columns}
        emptyOption="Nothing"
        onPick={(column) =>
          setPicks((held) => ({ ...held, columns: { ...held.columns, [name]: column } }))
        }
        trigger={
          <SourceTrigger
            source={read.columns[name] || undefined}
            missing="Pick a column"
            aria-label={`Column for ${name}`}
            data-testid={`judge-test-field-${name}`}
          />
        }
      />
    ),
    expectedSource: (
      <ColumnMenu
        value={read.expectedColumn}
        columns={dataset.columns}
        emptyOption="Nothing"
        onPick={(expected) => setPicks((held) => ({ ...held, expected }))}
        trigger={
          <SourceTrigger
            source={read.expectedColumn || undefined}
            missing="Pick a column"
            aria-label="Column for the expected answer"
            data-testid="judge-test-field-expected"
          />
        }
      />
    ),
  });
}
