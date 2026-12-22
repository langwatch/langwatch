/**
 * The online evaluations list while the editor is on: engine and model, level, last seven days,
 * cost a day, last run and creator, and status. A click on a row opens its Results tab.
 * Spec: modules/monitor/specs/online-evaluation-results-screens.feature.
 */

import { ListTable } from "@langwatch/design-system/list-table";
import { Menu } from "@langwatch/design-system/menu";
import {
  Badge,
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

import {
  judgedWordsOf,
  labelStripOf,
  topicsResultOf,
} from "../../model/online-evaluation-list-row.ts";
import { createdWordsOf, lastRunAgoOf } from "../../model/online-evaluation-provenance.ts";
import {
  cappedWordsOf,
  engineBadgeOf,
  evaluationModelsOf,
  matchReadingOf,
  levelNameOf,
  resultOf,
  type OnlineEvaluationSummaryRow,
  type WeekResult,
} from "../../model/online-evaluation-results-words.ts";
import { isTopicClusteringEvaluator } from "../../model/online-evaluation-topics.ts";
import { CostWords, EngineChip, ModelWords, ResultBar } from "../elements/result-words.tsx";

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
  const totals = summary.totals;
  if (summary.metric === "label" && isTopicClusteringEvaluator(row.evaluator)) {
    const topics = topicsResultOf(totals.labels);
    if (topics) return topics;
  }
  const result = resultOf({
    metric: summary.metric,
    totals,
    matches: matchReadingOf(row.evaluator),
    level: row.level,
  });
  if (summary.metric === "label" && totals.labels.length > 0) {
    return { ...result, bar: labelStripOf(totals.labels) };
  }
  return result;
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
    return <Skeleton height="8px" width="120px" data-testid={`monitor-result-loading-${row.id}`} />;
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
  return (
    <VStack align="start" gap={1} minWidth={0}>
      <ResultBar result={weekResultOf(row)} testId={`monitor-result-${row.id}`} />
      <JudgedWords row={row} />
      {capped && (
        <Badge colorPalette="orange" variant="subtle" data-testid={`monitor-capped-${row.id}`}>
          {capped}
        </Badge>
      )}
    </VStack>
  );
}

/** How many it judged, in the same seven days as the result above it. */
function JudgedWords({ row }: { row: OnlineEvaluationSummaryRow }) {
  return (
    <Text
      textStyle="xs"
      color="fg.subtle"
      fontVariantNumeric="tabular-nums"
      whiteSpace="nowrap"
      data-testid={`monitor-runs-${row.id}`}
    >
      {judgedWordsOf(row.summary?.totals.runs ?? 0)}
    </Text>
  );
}

/** When it last ran, and under it who created it and when. */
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
  const ago = lastRunAgoOf({ lastRunAt: row.summary?.lastRunAt, now });
  const created = createdWordsOf({
    createdByName: row.createdByName,
    createdAt: row.createdAt,
    timeZone,
  });
  return (
    <VStack align="start" gap={0} minWidth={0}>
      {summariesState === "loading" && <Skeleton height="14px" width="64px" />}
      {summariesState === "ready" && ago && (
        <Text
          textStyle="bodySm"
          color="fg.muted"
          whiteSpace="nowrap"
          data-testid={`monitor-last-run-${row.id}`}
        >
          {ago}
        </Text>
      )}
      {summariesState === "ready" && !ago && (
        <Text textStyle="bodySm" color="fg.subtle" whiteSpace="nowrap">
          Not this week
        </Text>
      )}
      {created && (
        <Text
          textStyle="xs"
          color="fg.subtle"
          title={created}
          data-testid={`monitor-created-${row.id}`}
        >
          {created}
        </Text>
      )}
    </VStack>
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
      <Tooltip content={`Paused automatically: ${row.autoPausedReason}`} showArrow>
        <Badge
          colorPalette="orange"
          variant="subtle"
          size="sm"
          whiteSpace="nowrap"
          data-testid="monitor-auto-paused"
        >
          Paused automatically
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
          <Text as="span" textStyle="bodySm" truncate title={row.name}>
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
        <VStack align="start" gap={1} minWidth={0}>
          <EngineChip
            engine={engineBadgeOf({ checkType: row.checkType, evaluator: row.evaluator })}
          />
          <ModelWords
            models={evaluationModelsOf(row.evaluator)}
            testId={`monitor-model-${row.id}`}
          />
        </VStack>
      </ListTable.Cell>
      <ListTable.Cell>
        <Text textStyle="bodySm" color="fg.muted">
          {levelNameOf(row.level)}
        </Text>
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
    <ListTable>
      <ListTable.Header>
        <ListTable.Row>
          <ListTable.ColumnHeader width="19%">Online evaluation</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="16%">Engine</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="9%">Level</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="25%">Last 7 days</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="8%">Cost a day</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="13%">Last ran</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="8%">Status</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="3%" label="Actions" />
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
