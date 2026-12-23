/**
 * The online evaluations list while the editor is on: each evaluation's creator, engine, level,
 * last seven days, runs and last run, cost a day and status, and a link to its Results tab.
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

import { autoPausedWordsOf } from "../../model/auto-paused-words.ts";
import { createdWordsOf, lastRunWordsOf } from "../../model/online-evaluation-provenance.ts";
import {
  cappedWordsOf,
  engineBadgeOf,
  evaluationModelsOf,
  matchReadingOf,
  formatCount,
  lateTracesWordsOf,
  levelNameOf,
  resultOf,
  type OnlineEvaluationSummaryRow,
} from "../../model/online-evaluation-results-words.ts";
import { MonitorLink } from "../elements/monitor-link.tsx";
import { CostWords, EngineChip, ResultBar } from "../elements/result-words.tsx";

/** The model an evaluation calls, under its engine, so its cost has a name beside it. */
function ModelWords({ models, rowId }: { models: readonly string[]; rowId: string }) {
  const model = models.join(", ");
  if (!model) return null;
  return (
    <Text
      textStyle="xs"
      color="fg.muted"
      truncate
      maxWidth="100%"
      title={model}
      data-testid={`monitor-model-${rowId}`}
    >
      {model}
    </Text>
  );
}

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
  onEdit: (monitorId: string) => void;
  onReplicate: (monitorId: string) => void;
  onToggle: (monitorId: string) => void;
  onDelete: (monitorId: string) => void;
};

export const detailsHref = (projectSlug: string, monitorId: string) =>
  `/${projectSlug}/online-evaluations/${encodeURIComponent(monitorId)}`;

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
      <Skeleton height="14px" width="160px" data-testid={`monitor-result-loading-${row.id}`} />
    );
  }
  if (summariesState === "failed") {
    return (
      <Text textStyle="sm" color="fg.muted">
        Results unavailable
      </Text>
    );
  }
  const summary = row.summary;
  const result = summary
    ? resultOf({
        metric: summary.metric,
        totals: summary.totals,
        matches: matchReadingOf(row.evaluator),
        level: row.level,
        skipReason: summary.topSkipReason,
      })
    : { text: "Waiting for traces", bar: [], waiting: true };
  const late = result.waiting ? lateTracesWordsOf(summary?.lateTraces) : null;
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
      {late ? (
        <Text
          textStyle="sm"
          color="fg.muted"
          whiteSpace="normal"
          data-testid={`monitor-result-${row.id}`}
        >
          {late}
        </Text>
      ) : (
        <ResultBar result={result} testId={`monitor-result-${row.id}`} />
      )}
      <LastRunWords row={row} now={now} />
      {capped && (
        <Badge colorPalette="orange" variant="subtle" data-testid={`monitor-capped-${row.id}`}>
          {capped}
        </Badge>
      )}
    </VStack>
  );
}

function CreatedWords({ row, timeZone }: { row: OnlineEvaluationSummaryRow; timeZone: string }) {
  const words = createdWordsOf({
    createdByName: row.createdByName,
    createdAt: row.createdAt,
    timeZone,
  });
  if (!words) return null;
  return (
    <Text textStyle="xs" color="fg.muted" data-testid={`monitor-created-${row.id}`}>
      {words}
    </Text>
  );
}

function LastRunWords({ row, now }: { row: OnlineEvaluationSummaryRow; now: number }) {
  const words = lastRunWordsOf({ lastRunAt: row.summary?.lastRunAt, now });
  if (!words) return null;
  return (
    <Text textStyle="xs" color="fg.muted" data-testid={`monitor-last-run-${row.id}`}>
      {words}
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
    <Tooltip
      content={`${autoPausedWordsOf(row.autoPausedReason).badge}: ${row.autoPausedReason}`}
      showArrow
    >
      <HStack gap={2}>
        {toggle}
        <Badge colorPalette="orange" variant="subtle" data-testid="monitor-auto-paused">
          {autoPausedWordsOf(row.autoPausedReason).badge}
        </Badge>
      </HStack>
    </Tooltip>
  );
}

export const OnlineEvaluationSummariesTable = ({
  projectSlug,
  rows,
  summariesState,
  canManage,
  canViewCost,
  timeZone,
  onEdit,
  onReplicate,
  onToggle,
  onDelete,
}: OnlineEvaluationSummariesTableProps) => (
  <ListTable>
    <ListTable.Header>
      <ListTable.Row>
        <ListTable.ColumnHeader width="24%">Online evaluation</ListTable.ColumnHeader>
        <ListTable.ColumnHeader width="13%">Engine</ListTable.ColumnHeader>
        <ListTable.ColumnHeader width="10%">Level</ListTable.ColumnHeader>
        <ListTable.ColumnHeader width="26%">Last 7 days</ListTable.ColumnHeader>
        <ListTable.ColumnHeader width="7%">Judged</ListTable.ColumnHeader>
        <ListTable.ColumnHeader width="9%">Cost a day</ListTable.ColumnHeader>
        <ListTable.ColumnHeader width="7%">Status</ListTable.ColumnHeader>
        <ListTable.ColumnHeader width="4%" label="Actions" />
      </ListTable.Row>
    </ListTable.Header>
    <ListTable.Body>
      {rows.map((row) => (
        <ListTable.Row key={row.id} data-testid={`monitor-row-${row.id}`}>
          <ListTable.Cell>
            <VStack align="start" gap={0.5} minWidth={0}>
              <Text textStyle="sm" fontWeight="medium">
                <MonitorLink href={detailsHref(projectSlug, row.id)} style={{ color: "inherit" }}>
                  {row.name}
                </MonitorLink>
              </Text>
              <HStack gap={1.5} flexWrap="wrap">
                {row.executionMode === "AS_GUARDRAIL" && (
                  <Badge colorPalette="gray" variant="subtle" size="sm" flexShrink={0}>
                    Guardrail
                  </Badge>
                )}
                <CreatedWords row={row} timeZone={timeZone} />
              </HStack>
            </VStack>
          </ListTable.Cell>
          <ListTable.Cell>
            <VStack align="start" gap={0.5} minWidth={0}>
              <EngineChip
                engine={engineBadgeOf({ checkType: row.checkType, evaluator: row.evaluator })}
              />
              <ModelWords models={evaluationModelsOf(row.evaluator)} rowId={row.id} />
            </VStack>
          </ListTable.Cell>
          <ListTable.Cell>
            <Text textStyle="sm" color="fg.muted">
              {levelNameOf(row.level)}
            </Text>
          </ListTable.Cell>
          <ListTable.Cell>
            <WeekCell
              row={row}
              summariesState={summariesState}
              timeZone={timeZone}
              now={nowEpochMs()}
            />
          </ListTable.Cell>
          <ListTable.Cell>
            {summariesState === "loading" ? (
              <Skeleton height="14px" width="32px" />
            ) : (
              <Text
                textStyle="sm"
                color="fg.muted"
                fontVariantNumeric="tabular-nums"
                data-testid={`monitor-runs-${row.id}`}
              >
                {summariesState === "failed" ? "" : formatCount(row.summary?.totals.runs ?? 0)}
              </Text>
            )}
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
            <StatusCell row={row} canManage={canManage} onToggle={onToggle} />
          </ListTable.Cell>
          <ListTable.Cell>
            {canManage && (
              <Menu.Root>
                <Menu.Trigger asChild>
                  <IconButton aria-label={`Actions for ${row.name}`} variant="ghost" size="sm">
                    <LuEllipsis />
                  </IconButton>
                </Menu.Trigger>
                <Menu.Content>
                  <Menu.Item
                    value="edit"
                    data-testid="monitor-action-edit"
                    onClick={() => onEdit(row.id)}
                  >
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
            )}
          </ListTable.Cell>
        </ListTable.Row>
      ))}
    </ListTable.Body>
  </ListTable>
);
