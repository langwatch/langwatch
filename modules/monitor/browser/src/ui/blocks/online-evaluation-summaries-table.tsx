/**
 * The online evaluations list while the editor is on: engine and model, level, last seven days,
 * cost a day, last run and creator, and status. A click on a row opens its Results tab.
 * Spec: modules/monitor/specs/online-evaluation-results-screens.feature.
 */

import { ListTable } from "@langwatch/design-system/list-table";
import { Menu } from "@langwatch/design-system/menu";
import { MeterBar } from "@langwatch/design-system/meter-bar";
import {
  Badge,
  Box,
  HStack,
  IconButton,
  Skeleton,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { Switch } from "@langwatch/design-system/switch";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { nowEpochMs } from "@langwatch/time";
import { LuCopy, LuEllipsis, LuPencil, LuTrash } from "react-icons/lu";

import { autoPausedWordsOf } from "../../model/auto-paused-words.ts";
import {
  judgedWordsOf,
  resultLinesOf,
  rowResultOf,
  trendOf,
  trendPointsOf,
} from "../../model/online-evaluation-list-row.ts";
import { createdWordsOf, lastRunAgoOf } from "../../model/online-evaluation-provenance.ts";
import {
  cappedWordsOf,
  engineBadgeOf,
  evaluationModelsOf,
  matchReadingOf,
  type OnlineEvaluationSummaryRow,
  type WeekResult,
} from "../../model/online-evaluation-results-words.ts";
import { isTopicClusteringEvaluator } from "../../model/online-evaluation-topics.ts";
import {
  LabelDistribution,
  Sparkline,
} from "../elements/online-evaluation-performance-preview.tsx";
import {
  CostWords,
  EngineChip,
  LevelWords,
  ModelWords,
  WeekTrend,
} from "../elements/result-words.tsx";

/** Where the seven-day read is: no answer yet, failed with nothing held, or answered. */
export type SummariesState = "loading" | "failed" | "ready";

/** A failed refresh keeps the results already held; only a read with nothing held is failed. */
export function summariesStateOf(query: { isError: boolean; data: unknown }): SummariesState {
  if (query.data !== undefined) return "ready";
  return query.isError ? "failed" : "loading";
}

export type OnlineEvaluationSummariesTableProps = {
  projectSlug: string;
  rows: readonly OnlineEvaluationSummaryRow[];
  summariesState: SummariesState;
  canManage: boolean;
  canViewCost: boolean;
  timeZone: string;
  /** Opens an evaluation's details page, from its name or anywhere on its row. */
  onOpen: (href: string) => void;
  onEdit: (monitorId: string) => void;
  onReplicate: (monitorId: string) => void;
  onToggle: (monitorId: string) => void;
  onDelete: (monitorId: string) => void;
};

export const detailsHref = (projectSlug: string, monitorId: string) =>
  `/${projectSlug}/online-evaluations/${encodeURIComponent(monitorId)}`;

/** The week as the row reads it: topics for topic clustering, each label's share for labels. */
function weekResultOf(row: OnlineEvaluationSummaryRow): WeekResult {
  const summary = row.summary;
  if (!summary) return { text: "Waiting for traces", bar: [], waiting: true };
  return rowResultOf({
    metric: summary.metric,
    totals: summary.totals,
    matches: matchReadingOf(row.evaluator),
    level: row.level,
    isTopics: isTopicClusteringEvaluator(row.evaluator),
  });
}

/** The graph beside the words: labels as a strip, a pass rate or score as a line over the days. */
function WeekGraph({ row, result }: { row: OnlineEvaluationSummaryRow; result: WeekResult }) {
  const summary = row.summary;
  if (summary?.metric === "label" && summary.totals.labels.length > 0) {
    return <LabelDistribution labels={summary.totals.labels} name={row.name} />;
  }
  if (summary && matchReadingOf(row.evaluator) && result.bar.length > 0) {
    return (
      <Box flexShrink={0} width="112px">
        <MeterBar width="112px" height="8px" segments={result.bar} data-testid="result-bar" />
      </Box>
    );
  }
  const points = summary ? trendPointsOf({ metric: summary.metric, days: summary.days }) : [];
  return <Sparkline points={points} trend={trendOf(points)} name={row.name} />;
}

function WeekCell({
  row,
  summariesState,
  timeZone,
  now,
}: {
  row: OnlineEvaluationSummaryRow;
  summariesState: SummariesState;
  timeZone: string;
  now: number;
}) {
  if (summariesState === "loading") {
    return (
      <Skeleton height="32px" width="200px" data-testid={`monitor-result-loading-${row.id}`} />
    );
  }
  if (summariesState === "failed") {
    return (
      <Text textStyle="xs" color="fg.subtle">
        Results unavailable
      </Text>
    );
  }
  const summary = row.summary;
  const capped = summary
    ? cappedWordsOf({
        cappedUntil: summary.cappedUntil,
        executionMode: row.executionMode,
        now,
        timeZone,
      })
    : null;
  const result = weekResultOf(row);
  const runs = summary?.totals.runs ?? 0;
  const lines = resultLinesOf({ text: result.text, runs });
  return (
    <VStack align="start" gap={1} minWidth={0}>
      <WeekTrend
        graph={<WeekGraph row={row} result={result} />}
        headline={lines.headline}
        detail={lines.detail}
        waiting={result.waiting}
        title={`${result.text}. ${judgedWordsOf(runs)} in the last 7 days.`}
        testId={`monitor-result-${row.id}`}
      />
      {capped && (
        <Badge colorPalette="orange" variant="subtle" data-testid={`monitor-capped-${row.id}`}>
          {capped}
        </Badge>
      )}
    </VStack>
  );
}

/** When it last ran; who created it and when reads on hover. */
function LastRunCell({
  row,
  timeZone,
  now,
  summariesState,
}: {
  row: OnlineEvaluationSummaryRow;
  timeZone: string;
  now: number;
  summariesState: SummariesState;
}) {
  if (summariesState === "loading") return <Skeleton height="14px" width="64px" />;
  const ago =
    summariesState === "ready" ? lastRunAgoOf({ lastRunAt: row.summary?.lastRunAt, now }) : null;
  const created = createdWordsOf({
    createdByName: row.createdByName,
    createdAt: row.createdAt,
    timeZone,
  });
  return (
    <Text
      textStyle="bodySm"
      color={ago ? "fg.muted" : "fg.subtle"}
      whiteSpace="nowrap"
      title={created ?? undefined}
      data-testid={`monitor-last-run-${row.id}`}
    >
      {ago ?? "Not this week"}
    </Text>
  );
}

function StatusCell({
  row,
  canManage,
  onToggle,
}: {
  row: OnlineEvaluationSummaryRow;
  canManage: boolean;
  onToggle: (monitorId: string) => void;
}) {
  const toggle = (
    <Switch
      size="sm"
      colorPalette="green"
      checked={row.enabled}
      disabled={!canManage}
      inputProps={{ "aria-label": `${row.enabled ? "Pause" : "Resume"} ${row.name}` }}
      onCheckedChange={() => onToggle(row.id)}
    />
  );
  if (!row.autoPausedReason) return toggle;
  return (
    <VStack align="start" gap={1}>
      {toggle}
      <Tooltip
        content={`${autoPausedWordsOf(row.autoPausedReason).badge}: ${row.autoPausedReason}`}
        showArrow
      >
        <Badge
          colorPalette="orange"
          variant="subtle"
          size="sm"
          whiteSpace="nowrap"
          data-testid="monitor-auto-paused"
        >
          {autoPausedWordsOf(row.autoPausedReason).badge}
        </Badge>
      </Tooltip>
    </VStack>
  );
}

function RowMenu({
  row,
  onEdit,
  onReplicate,
  onDelete,
}: {
  row: OnlineEvaluationSummaryRow;
  onEdit: (monitorId: string) => void;
  onReplicate: (monitorId: string) => void;
  onDelete: (monitorId: string) => void;
}) {
  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <IconButton aria-label={`Actions for ${row.name}`} variant="ghost" size="sm">
          <LuEllipsis />
        </IconButton>
      </Menu.Trigger>
      <Menu.Content>
        <Menu.Item value="edit" data-testid="monitor-action-edit" onClick={() => onEdit(row.id)}>
          <LuPencil />
          Edit
        </Menu.Item>
        <Menu.Item value="replicate" onClick={() => onReplicate(row.id)}>
          <LuCopy />
          Replicate to another project
        </Menu.Item>
        <Menu.Item
          value="delete"
          color="red.fg"
          data-testid="monitor-action-delete"
          onClick={() => onDelete(row.id)}
        >
          <LuTrash />
          Delete
        </Menu.Item>
      </Menu.Content>
    </Menu.Root>
  );
}

function SummaryRow({
  row,
  projectSlug,
  summariesState,
  canManage,
  canViewCost,
  timeZone,
  now,
  onOpen,
  onEdit,
  onReplicate,
  onToggle,
  onDelete,
}: Omit<OnlineEvaluationSummariesTableProps, "rows"> & {
  row: OnlineEvaluationSummaryRow;
  now: number;
}) {
  const href = detailsHref(projectSlug, row.id);
  return (
    <ListTable.Row data-testid={`monitor-row-${row.id}`} onActivate={() => onOpen(href)}>
      <ListTable.Cell>
        <HStack gap={2} minWidth={0}>
          <Text as="span" textStyle="bodySm" fontWeight="medium" truncate title={row.name}>
            <ListTable.RowAction href={href} onNavigate={() => onOpen(href)}>
              {row.name}
            </ListTable.RowAction>
          </Text>
          {row.executionMode === "AS_GUARDRAIL" && (
            <Badge colorPalette="gray" variant="subtle" size="sm" flexShrink={0}>
              Guardrail
            </Badge>
          )}
        </HStack>
      </ListTable.Cell>
      <ListTable.Cell>
        <HStack gap={2} minWidth={0} overflow="hidden">
          <EngineChip
            engine={engineBadgeOf({ checkType: row.checkType, evaluator: row.evaluator })}
          />
          <ModelWords
            models={evaluationModelsOf(row.evaluator)}
            testId={`monitor-model-${row.id}`}
          />
        </HStack>
      </ListTable.Cell>
      <ListTable.Cell>
        <LevelWords level={row.level} testId={`monitor-level-${row.id}`} />
      </ListTable.Cell>
      <ListTable.Cell>
        <WeekCell row={row} summariesState={summariesState} timeZone={timeZone} now={now} />
      </ListTable.Cell>
      <ListTable.Cell>
        {summariesState === "loading" && <Skeleton height="14px" width="48px" />}
        {summariesState === "ready" && (
          <CostWords
            costUsd={row.summary?.costPerDayUsd ?? null}
            canViewCost={canViewCost}
            testId={`monitor-cost-${row.id}`}
          />
        )}
      </ListTable.Cell>
      <ListTable.Cell>
        <LastRunCell row={row} timeZone={timeZone} now={now} summariesState={summariesState} />
      </ListTable.Cell>
      <ListTable.Cell>
        <StatusCell row={row} canManage={canManage} onToggle={onToggle} />
      </ListTable.Cell>
      <ListTable.Cell>
        {canManage && (
          <RowMenu row={row} onEdit={onEdit} onReplicate={onReplicate} onDelete={onDelete} />
        )}
      </ListTable.Cell>
    </ListTable.Row>
  );
}

export const OnlineEvaluationSummariesTable = ({
  rows,
  ...shared
}: OnlineEvaluationSummariesTableProps) => {
  const now = nowEpochMs();
  return (
    <ListTable tableLayout="fixed">
      <ListTable.Header>
        <ListTable.Row>
          <ListTable.ColumnHeader width="17%">Online evaluation</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="21%">Engine</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="10%">Level</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="23%">Last 7 days</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="8%">Cost a day</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="11%">Last ran</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="6%">Status</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="4%" label="Actions" />
        </ListTable.Row>
      </ListTable.Header>
      <ListTable.Body>
        {rows.map((row) => (
          <SummaryRow key={row.id} row={row} now={now} {...shared} />
        ))}
      </ListTable.Body>
    </ListTable>
  );
};
