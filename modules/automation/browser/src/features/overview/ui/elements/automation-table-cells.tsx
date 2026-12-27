import {
  CADENCE_LABELS,
  CADENCE_WINDOW_MS,
  type NotificationCadence,
} from "@langwatch/automation-contract";
import { ListTable } from "@langwatch/design-system/list-table";
import {
  Badge,
  Box,
  Button,
  Heading,
  HStack,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { type TimeInput, nowInstant, toEpochMs, readableDate } from "@langwatch/time";
import { HelpCircle, Plus } from "lucide-react";
import { Fragment } from "react";

import type { TriggerActionParams } from "../../model/trigger-action-params.ts";

export interface AutomationListTrigger {
  active: boolean;
  notificationCadence: string;
}

export interface AutomationTriggerStats {
  lastFiredAt: TimeInput | null;
}

export interface AutomationReportSchedule {
  nextRunAt: TimeInput | null;
  lastRunAt: TimeInput | null;
}

export type FormatTimeAgo = (timestamp: number) => string | undefined;

/** Column header with a help tooltip explaining the metric. */
export function MetricHeader({ label, help }: { label: string; help: string }) {
  return (
    <HStack gap={1}>
      <Text as="span">{label}</Text>
      <Tooltip content={help}>
        <Box color="fg.muted" display="inline-flex" cursor="help">
          <HelpCircle size={12} />
        </Box>
      </Tooltip>
    </HStack>
  );
}

/**
 * Second line under "Last fired" for automations on a digest schedule:
 * shows when the next bundled send is due (relative to the latest fire),
 * or the schedule itself when nothing recent is pending.
 */
function DigestScheduleHint({
  active,
  cadence,
  lastFiredAt,
}: {
  active: boolean;
  cadence: string;
  lastFiredAt: TimeInput | null;
}) {
  const windowMs = CADENCE_WINDOW_MS[cadence as NotificationCadence] ?? 0;
  if (!active || windowMs <= 0) return null;

  const dueAt = lastFiredAt ? toEpochMs(lastFiredAt) + windowMs : null;
  const now = nowInstant().epochMilliseconds;
  const label =
    dueAt && dueAt > now
      ? `Next digest due in ~${Math.max(1, Math.ceil((dueAt - now) / 60_000))}m`
      : `Digest: ${CADENCE_LABELS[cadence as NotificationCadence]?.toLowerCase() ?? cadence}`;

  return (
    <Tooltip content="New matches are bundled into one message on this schedule.">
      <Text textStyle="xs" color="fg.muted" cursor="help">
        {label}
      </Text>
    </Tooltip>
  );
}

export function LastFiredCell({
  trigger,
  stats,
  formatTimeAgo,
}: {
  trigger: AutomationListTrigger;
  stats: AutomationTriggerStats | undefined;
  formatTimeAgo: FormatTimeAgo;
}) {
  return (
    <VStack align="start" gap={0.5}>
      {stats?.lastFiredAt ? (
        <Text as="span">{formatTimeAgo(toEpochMs(stats.lastFiredAt))}</Text>
      ) : (
        <Text as="span" color="fg.muted">
          —
        </Text>
      )}
      <DigestScheduleHint
        active={trigger.active}
        cadence={trigger.notificationCadence}
        lastFiredAt={stats?.lastFiredAt ?? null}
      />
    </VStack>
  );
}

/**
 * Section header for one automation kind: an accent-coloured icon chip
 * gives it identity; the summary is scannable, full detail lives in the
 * `(?)` tooltip (`copywriting.md`). `accent` is a shared Chakra token.
 */
export function SectionHeader({
  icon,
  accent,
  title,
  count,
  details,
  addLabel,
  onAdd,
}: {
  icon: React.ReactNode;
  accent: string;
  title: string;
  count: number;
  details: string;
  addLabel: string;
  onAdd: () => void;
}) {
  return (
    <HStack width="full" align="center" gap={3} flexWrap="wrap">
      <Box
        colorPalette={accent}
        bg="colorPalette.subtle"
        color="colorPalette.fg"
        borderRadius="lg"
        padding={2}
        display="flex"
        flexShrink={0}
      >
        {icon}
      </Box>
      <HStack gap={2} align="center" flex="1 0 auto">
        <Heading size="sm">{title}</Heading>
        <Badge colorPalette={accent} variant="subtle" borderRadius="full">
          {count}
        </Badge>
        <Tooltip content={details}>
          <Box color="fg.muted" display="inline-flex" cursor="help">
            <HelpCircle size={13} />
          </Box>
        </Tooltip>
      </HStack>
      <Button
        size="sm"
        variant="outline"
        colorPalette={accent}
        data-testid={`automation-add-${title.toLowerCase()}`}
        onClick={onAdd}
        flexShrink={0}
      >
        <Plus size={14} /> {addLabel}
      </Button>
    </HStack>
  );
}

// A report's next and last run from the scheduler; these are the only honest answer to "when
// does this actually go out?" since cron only describes the schedule, scheduler owns instants.
export function ReportRunCells({
  schedule,
  loading,
  formatTimeAgo,
}: {
  schedule?: AutomationReportSchedule;
  loading: boolean;
  formatTimeAgo: FormatTimeAgo;
}) {
  if (loading) {
    return (
      <>
        <ListTable.Cell>
          <Text textStyle="sm" color="fg.muted">
            …
          </Text>
        </ListTable.Cell>
        <ListTable.Cell>
          <Text textStyle="sm" color="fg.muted">
            …
          </Text>
        </ListTable.Cell>
      </>
    );
  }
  return (
    <>
      <ListTable.Cell nowrap>
        {schedule?.nextRunAt ? (
          <Tooltip content={readableDate(schedule.nextRunAt).toLocaleString()}>
            <Text textStyle="sm" cursor="help">
              {formatTimeAgo(toEpochMs(schedule.nextRunAt))}
            </Text>
          </Tooltip>
        ) : (
          <Text textStyle="sm" color="fg.muted">
            {schedule ? "Paused" : "Not scheduled"}
          </Text>
        )}
      </ListTable.Cell>
      <ListTable.Cell nowrap>
        {schedule?.lastRunAt ? (
          <Tooltip content={readableDate(schedule.lastRunAt).toLocaleString()}>
            <Text textStyle="sm" cursor="help">
              {formatTimeAgo(toEpochMs(schedule.lastRunAt))}
            </Text>
          </Tooltip>
        ) : (
          <Text textStyle="sm" color="fg.muted">
            Not yet
          </Text>
        )}
      </ListTable.Cell>
    </>
  );
}

/** Email addresses that wrap at their seams (after `@`, before a `.`), never mid-word. */
export function EmailList({ emails }: { emails: string[] }) {
  return (
    <>
      {emails.map((email, i) => (
        <Fragment key={`${i}-${email}`}>
          {i > 0 ? ", " : null}
          <span>
            {email
              .split(/(?=\.)|(?<=@)/)
              .flatMap((part, j) => (j === 0 ? [part] : [<wbr key={`${j}-${part}`} />, part]))}
          </span>
        </Fragment>
      ))}
    </>
  );
}

/** Report "Sends" cell — what the report is about (the subject facet): a
 *  dashboard, a named custom graph, or a top-N trace table. */
export function ReportSubjectCell({
  actionParams,
  graphNameById,
}: {
  actionParams: TriggerActionParams;
  graphNameById: Map<string, string>;
}) {
  const source = (
    actionParams as {
      source?: { kind?: string; topN?: number; customGraphId?: string };
    }
  ).source;
  if (source?.kind === "customGraph") {
    const name = source.customGraphId ? graphNameById.get(source.customGraphId) : undefined;
    return (
      <VStack align="start" gap={0}>
        <Text textStyle="sm" fontWeight="medium">
          Custom graph
        </Text>
        <Text textStyle="xs" color="fg.muted" lineClamp={1}>
          {name ?? "graph"}
        </Text>
      </VStack>
    );
  }
  if (source?.kind === "dashboard") {
    return (
      <Text textStyle="sm" fontWeight="medium">
        Analytics dashboard
      </Text>
    );
  }
  return (
    <VStack align="start" gap={0}>
      <Text textStyle="sm" fontWeight="medium">
        Top {source?.topN ?? 5} traces
      </Text>
      <Text textStyle="xs" color="fg.muted">
        matching your filters
      </Text>
    </VStack>
  );
}
