/**
 * The online evaluations list while the editor is on: engine and model, level, last seven days,
 * cost a day, when it was created and last ran, and status. A click on a row opens its Results tab.
 * Spec: modules/monitor/specs/online-evaluation-results-screens.feature.
 */

import { FormattedDate } from "@langwatch/design-system/formatted-date";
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
import { LuCopy, LuEllipsis, LuPencil, LuTrash } from "react-icons/lu";

import { useNowUntil } from "../../behavior/use-now-until.ts";
import { type AutoPausedPlan, autoPausedWordsOf } from "../../model/auto-paused-words.ts";
import {
  idleWordsOf,
  judgedWordsOf,
  rowResultOf,
  trendOf,
  trendPointsOf,
} from "../../model/online-evaluation-list-row.ts";
import {
  createdOnOf,
  createdWordsOf,
  quietSinceWordsOf,
} from "../../model/online-evaluation-provenance.ts";
import {
  cappedWordsOf,
  engineBadgeOf,
  evaluationModelsOf,
  failedRunsWarningOf,
  matchReadingOf,
  lateTracesWordsOf,
  resultsLevelOf,
  type OnlineEvaluationSummaryRow,
  type WeekResult,
} from "../../model/online-evaluation-results-words.ts";
import { isTopicClusteringEvaluator } from "../../model/online-evaluation-topics.ts";
import { monitorStatusOf, PII_GUARDRAIL_OFF } from "../../model/pii-price-words.ts";
import { ModelNotice } from "../elements/model-notice.tsx";
import {
  LabelDistribution,
  Sparkline,
} from "../elements/online-evaluation-performance-preview.tsx";
import { PiiRowStatus } from "../elements/pii-row-status.tsx";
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
  /** When the seven days were read, which decides what is over; not the time of a render. */
  readAt: number;
  canManage: boolean;
  canViewCost: boolean;
  timeZone: string;
  /** The organization's plan, which words a pause stored with the free words. */
  plan: AutoPausedPlan;
  /** Opens an evaluation's details page, from its name or anywhere on its row. */
  onOpen: (href: string) => void;
  onEdit: (monitorId: string) => void;
  onReplicate: (monitorId: string) => void;
  onToggle: (monitorId: string) => void;
  onConfirmPrice: () => void;
  onDelete: (monitorId: string) => void;
};

export const detailsHref = (projectSlug: string, monitorId: string) =>
  `/${projectSlug}/online-evaluations/${encodeURIComponent(monitorId)}`;

/** Whether anything ran this week, judged or not: without a run there was nothing to cost. */
function ranThisWeek({ summary }: OnlineEvaluationSummaryRow): boolean {
  if (!summary) return false;
  const { runs, errors, skipped } = summary.totals;
  return runs + errors + skipped > 0;
}

/** The week as the row reads it: topics for topic clustering, each label's share for labels. */
function weekResultOf({ row, now }: { row: OnlineEvaluationSummaryRow; now: number }): WeekResult {
  const summary = row.summary;
  const idle = { ...idleWordsOf({ ...row, now }), bar: [], waiting: true };
  if (!summary) return idle;
  const result = rowResultOf({
    metric: summary.metric,
    totals: summary.totals,
    matches: matchReadingOf(row.evaluator),
    level: resultsLevelOf({ level: row.level, query: row.query }),
    skipReason: summary.topSkipReason,
    skipCode: summary.topSkipCode,
    isTopics: isTopicClusteringEvaluator(row.evaluator),
  });
  return result.waiting ? idle : result;
}

/**
 * The graph beside the words: labels as a strip, a pass rate or score as a line over the days.
 * A week without either draws none, which leaves its words the whole cell.
 */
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
  if (!summary?.metric) return null;
  const points = trendPointsOf({ metric: summary.metric, days: summary.days });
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
  const clock = useNowUntil({ until: row.summary?.cappedUntil });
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
        now: clock,
        timeZone,
      })
    : null;
  const result = weekResultOf({ row, now });
  const late = result.waiting ? lateTracesWordsOf(summary?.lateTraces) : null;
  const runs = summary?.totals.runs ?? 0;
  const quiet = capped
    ? null
    : quietSinceWordsOf({ ...row, lastRunAt: summary?.lastRunAt, now, timeZone });
  return (
    <VStack align="start" gap={1} minWidth={0}>
      {late ? (
        <Text
          textStyle="xs"
          color="fg.subtle"
          whiteSpace="normal"
          data-testid={`monitor-result-${row.id}`}
        >
          {late}
        </Text>
      ) : (
        <WeekTrend
          graph={result.waiting ? null : <WeekGraph row={row} result={result} />}
          headline={result.headline}
          detail={result.detail ?? judgedWordsOf(runs)}
          waiting={result.waiting}
          title={`${result.text}. ${judgedWordsOf(runs)} in the last 7 days.`}
          testId={`monitor-result-${row.id}`}
        />
      )}
      {quiet && (
        <Text textStyle="xs" color="orange.fg" data-testid={`monitor-quiet-${row.id}`}>
          {quiet}
        </Text>
      )}
      <FailedRunsBadge row={row} />
      {capped && (
        <Badge colorPalette="orange" variant="subtle" data-testid={`monitor-capped-${row.id}`}>
          {capped}
        </Badge>
      )}
    </VStack>
  );
}

/** How many of the week's runs failed, or that every one did and nothing was judged. */
function FailedRunsBadge({ row }: { row: OnlineEvaluationSummaryRow }) {
  if (!row.summary) return null;
  const failed = failedRunsWarningOf({
    totals: row.summary.totals,
    level: resultsLevelOf({ level: row.level, query: row.query }),
  });
  if (!failed) return null;
  return (
    <Badge
      colorPalette={failed.judgesNothing ? "red" : "orange"}
      variant="subtle"
      data-testid={`monitor-failed-${row.id}`}
    >
      {failed.text}
    </Badge>
  );
}

/** The day it was created over who created it. */
function CreatedCell({ row, timeZone }: { row: OnlineEvaluationSummaryRow; timeZone: string }) {
  const on = createdOnOf({ createdAt: row.createdAt, timeZone });
  const { createdByName, createdAt } = row;
  return (
    <VStack
      align="start"
      gap={0}
      minWidth={0}
      title={createdWordsOf({ createdByName, createdAt, timeZone }) ?? undefined}
      data-testid={`monitor-created-${row.id}`}
    >
      <Text textStyle="bodySm" color={on ? "fg.muted" : "fg.subtle"} whiteSpace="nowrap">
        {on ?? "Not recorded"}
      </Text>
      {createdByName && (
        <Text textStyle="xs" color="fg.subtle" truncate maxWidth="full">
          {createdByName}
        </Text>
      )}
    </VStack>
  );
}

/** When it last ran; a read that failed does not say it ran no more this week. */
function LastRunCell({
  row,
  summariesState,
}: {
  row: OnlineEvaluationSummaryRow;
  summariesState: SummariesState;
}) {
  if (summariesState === "loading") return <Skeleton height="14px" width="64px" />;
  const lastRunAt = summariesState === "ready" ? row.summary?.lastRunAt : null;
  const ago = lastRunAt ? <FormattedDate value={lastRunAt} display="relative" past /> : null;
  return (
    <Text
      textStyle="bodySm"
      color={ago ? "fg.muted" : "fg.subtle"}
      whiteSpace="nowrap"
      data-testid={`monitor-last-run-${row.id}`}
    >
      {ago ?? (summariesState === "failed" ? "Unavailable" : "Not this week")}
    </Text>
  );
}

function StatusCell({
  row,
  canManage,
  plan,
  onToggle,
}: {
  row: OnlineEvaluationSummaryRow;
  canManage: boolean;
  plan: AutoPausedPlan;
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
  if (row.checksNothing) {
    const { label, palette } = monitorStatusOf(row);
    return (
      <VStack align="start" gap={1}>
        {toggle}
        <Badge colorPalette={palette} variant="subtle" size="sm" whiteSpace="nowrap">
          {label}
        </Badge>
      </VStack>
    );
  }
  if (!row.autoPausedReason) {
    if (row.piiStatus !== "off_guardrail") return toggle;
    return (
      <Tooltip content={PII_GUARDRAIL_OFF} showArrow>
        <Box as="span">{toggle}</Box>
      </Tooltip>
    );
  }
  const words = autoPausedWordsOf({
    reason: row.autoPausedReason,
    cause: row.autoPausedCause,
    plan,
  });
  return (
    <VStack align="start" gap={1}>
      {toggle}
      <Tooltip content={`${words.badge}: ${words.reason}`} showArrow>
        <Badge
          colorPalette="orange"
          variant="subtle"
          size="sm"
          whiteSpace="nowrap"
          data-testid="monitor-auto-paused"
        >
          Paused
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
  plan,
  readAt,
  onOpen,
  onEdit,
  onReplicate,
  onToggle,
  onConfirmPrice,
  onDelete,
}: Omit<OnlineEvaluationSummariesTableProps, "rows"> & {
  row: OnlineEvaluationSummaryRow;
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
        <VStack align="start" gap={1} minWidth={0}>
          <EngineChip
            engine={engineBadgeOf({ checkType: row.checkType, evaluator: row.evaluator })}
          />
          <ModelWords
            models={evaluationModelsOf(row.evaluator)}
            testId={`monitor-model-${row.id}`}
          />
          <ModelNotice notice={row.modelNotice} />
          <PiiRowStatus row={row} canManage={canManage} onConfirmPrice={onConfirmPrice} />
        </VStack>
      </ListTable.Cell>
      <ListTable.Cell>
        <LevelWords level={row.level} testId={`monitor-level-${row.id}`} />
      </ListTable.Cell>
      <ListTable.Cell>
        <WeekCell row={row} summariesState={summariesState} timeZone={timeZone} now={readAt} />
      </ListTable.Cell>
      <ListTable.Cell>
        {summariesState === "loading" && <Skeleton height="14px" width="48px" />}
        {summariesState === "ready" && canViewCost && !ranThisWeek(row) && (
          <Text textStyle="bodySm" color="fg.subtle" data-testid={`monitor-cost-${row.id}`}>
            None
          </Text>
        )}
        {summariesState === "ready" && (!canViewCost || ranThisWeek(row)) && (
          <CostWords
            costUsd={row.summary?.costPerDayUsd ?? null}
            canViewCost={canViewCost}
            testId={`monitor-cost-${row.id}`}
          />
        )}
      </ListTable.Cell>
      <ListTable.Cell>
        <CreatedCell row={row} timeZone={timeZone} />
      </ListTable.Cell>
      <ListTable.Cell>
        <LastRunCell row={row} summariesState={summariesState} />
      </ListTable.Cell>
      <ListTable.Cell>
        <StatusCell row={row} canManage={canManage} plan={plan} onToggle={onToggle} />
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
  return (
    <ListTable
      tableLayout="fixed"
      headerCase="sentence"
      scroll="x"
      scrollLabel="Online evaluations"
      minWidth="75rem"
    >
      <ListTable.Header>
        <ListTable.Row>
          <ListTable.ColumnHeader width="15.4%">Online evaluation</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="17.8%">Engine</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="9.6%">Level</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="20.6%">Last 7 days</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="6.7%">Cost a day</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="8.2%">Created</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="9.1%">Last ran</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="9.2%">Status</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="3.4%" label="Actions" />
        </ListTable.Row>
      </ListTable.Header>
      <ListTable.Body>
        {rows.map((row) => (
          <SummaryRow key={row.id} row={row} {...shared} />
        ))}
      </ListTable.Body>
    </ListTable>
  );
};
