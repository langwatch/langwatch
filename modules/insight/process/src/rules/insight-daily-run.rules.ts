/**
 * What a daily run derives from its own identity, never from a clock: its ids, the fixed
 * dates it reads, its conversation's title and which insight a finding repeats. Delivery is at
 * least once, so a run carried out twice must name the same schedule, insights and dates.
 */

import { createHash } from "node:crypto";

import { curatedBoardPointerId, curatedBoardWidgetById } from "@langwatch/analytics-catalogue";
import {
  INSIGHT_RUN_MAX_INSIGHTS_CHOICES,
  type InsightEntry,
  insightFolder,
  type InsightReplay,
  type InsightRunBoard,
  type InsightRunOutcome,
  type InsightRunReason,
  type InsightRunSettledEventData,
} from "@langwatch/insight-contract";
import { Temporal } from "@langwatch/time";

function digest(parts: readonly string[]): string {
  return createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 32);
}

/** One schedule per person and board in a project, by construction. */
export function dailyScheduleId({
  projectId,
  userId,
  board,
}: {
  projectId: string;
  userId: string;
  board: Pick<InsightRunBoard, "kind" | "id">;
}): string {
  return `insightschedule_${digest([projectId, userId, board.kind, board.id])}`;
}

/**
 * Whether a run event names the schedule its own project, person and board derive. An event
 * that names any other is refused, so no run acts for a person its schedule is not for.
 */
export function isOwnScheduleId({
  scheduleId,
  ...owner
}: {
  scheduleId: string;
  projectId: string;
  userId: string;
  board: Pick<InsightRunBoard, "kind" | "id">;
}): boolean {
  return scheduleId === dailyScheduleId(owner);
}

/** The id of the insight a run files for its finding at `position`: the same on a retry. */
export function runInsightId({
  scheduleId,
  runId,
  position,
}: {
  scheduleId: string;
  runId: string;
  position: number;
}): string {
  return `insight_run_${digest([scheduleId, runId, String(position)])}`;
}

/**
 * The id of the card a run's board check files under `key`: the same on a retry, whatever else
 * that attempt found, and never the id of a finding.
 */
export function boardCheckInsightId({
  scheduleId,
  runId,
  key,
}: {
  scheduleId: string;
  runId: string;
  key: string;
}): string {
  return `insight_check_${digest([scheduleId, runId, key])}`;
}

type RunRef = Readonly<{ scheduleId: string; runId: string }>;

/** Whether the run's board check filed this card, on any attempt. */
export function isBoardCheckCardOfRun({
  entry: { id, findingKey },
  run: { scheduleId, runId },
}: {
  entry: Pick<InsightEntry, "id" | "findingKey">;
  run: RunRef;
}): boolean {
  return findingKey !== null && id === boardCheckInsightId({ scheduleId, runId, key: findingKey });
}

/** No run files more findings than this, so no finding's id names a later position. */
const MOST_FINDINGS = Math.max(...INSIGHT_RUN_MAX_INSIGHTS_CHOICES);

/** The stored insights the run filed itself, on any attempt; one it only renewed is not. */
export function insightIdsFiledByRun({
  entries,
  run,
}: {
  entries: readonly InsightEntry[];
  run: RunRef;
}): string[] {
  const { scheduleId, runId } = run;
  const findingIds = new Set(
    Array.from({ length: MOST_FINDINGS }, (_, position) =>
      runInsightId({ scheduleId, runId, position }),
    ),
  );
  return entries
    .filter((entry) => findingIds.has(entry.id) || isBoardCheckCardOfRun({ entry, run }))
    .map(({ id }) => id);
}

/** How many insights a run filed, as its outcome records it. */
export type RunFiledCount = Pick<InsightRunSettledEventData, "filedCount" | "isFiledCountUnknown">;

/** What the rows and the audit line keep of a recorded count: null when it is not known. */
export function toKnownFiledCount({
  filedCount,
  isFiledCountUnknown,
}: RunFiledCount): number | null {
  return isFiledCountUnknown === true ? null : filedCount;
}

/**
 * A run's end with what it filed counted in. A run that found nothing else still filed
 * something; one that was skipped or failed stays so, and says how many it filed.
 */
export function withFiledCount<
  End extends Readonly<{ outcome: InsightRunOutcome; reason: InsightRunReason | null }>,
>({ end, filed }: { end: End; filed: RunFiledCount }): End & RunFiledCount {
  if (end.outcome !== "nothing" || filed.filedCount === 0) return { ...end, ...filed };
  return { ...end, ...filed, outcome: "filed", reason: null };
}

/** A half-open `[start, end)` in epoch milliseconds. */
type RunWindow = Readonly<{ start: number; end: number }>;

/** The day a run reads and the day before it, to compare with. */
export type DailyRunWindows = Readonly<{ window: RunWindow; previous: RunWindow }>;

/** One-hour steps: a day reads as 24 points, on Langy's side and on the card that replays it. */
export const DAILY_RUN_GRANULARITY_SECONDS = 3_600;

/** The last full day before `slot` in `timezone`, and the full day before that one. */
export function dailyRunWindows({
  slot,
  timezone,
}: {
  slot: number;
  timezone: string;
}): DailyRunWindows {
  const today = Temporal.Instant.fromEpochMilliseconds(slot)
    .toZonedDateTimeISO(timezone)
    .startOfDay();
  const yesterday = today.subtract({ days: 1 });
  const dayBefore = today.subtract({ days: 2 });
  return {
    window: { start: yesterday.epochMilliseconds, end: today.epochMilliseconds },
    previous: { start: dayBefore.epochMilliseconds, end: yesterday.epochMilliseconds },
  };
}

/**
 * The run's window as an insight's query replays it, with the values the query takes and the
 * axis titles Langy wrote for its chart, kept only when there are some.
 */
export function dailyRunReplay({
  window,
  parameters = {},
  yLabel = null,
  xLabel = null,
}: {
  window: RunWindow;
  parameters?: InsightReplay["parameters"];
  yLabel?: string | null;
  xLabel?: string | null;
}): InsightReplay {
  return {
    start: window.start,
    end: window.end,
    granularitySeconds: DAILY_RUN_GRANULARITY_SECONDS,
    period: null,
    parameters,
    ...(yLabel === null ? {} : { yLabel }),
    ...(xLabel === null ? {} : { xLabel }),
  };
}

const MAX_TITLE_BOARD_NAME_LENGTH = 120;

/** How the run's conversation reads in the person's Langy history. */
export function dailyRunConversationTitle({
  boardName,
  window,
  timezone,
}: {
  boardName: string;
  window: RunWindow;
  timezone: string;
}): string {
  const day = Temporal.Instant.fromEpochMilliseconds(window.start)
    .toZonedDateTimeISO(timezone)
    .toPlainDate()
    .toString();
  const board = boardName.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_BOARD_NAME_LENGTH);
  return `Daily insights - ${board} - ${day}`;
}

const MAX_POINTER_NAME_LENGTH = 200;

/**
 * The board id an insight keeps for a run's board: a From LangWatch board's is the one a chat
 * on that board files, so both name one board.
 */
export function insightBoardPointerId({ kind, id }: Pick<InsightRunBoard, "kind" | "id">): string {
  return kind === "template" ? curatedBoardPointerId(id) : id;
}

/**
 * The pointer a run's finding keeps: as a chat on that board files it. Langy reads a From
 * LangWatch widget by its `template:<templateId>:<key>` id; the insight keeps its key.
 */
export function runFindingPointer({
  board,
  name,
  widget,
}: {
  board: Pick<InsightRunBoard, "kind" | "id">;
  name: string;
  widget: { id: string; name: string } | null;
}): { id: string; name: string; widget: { id: string; name: string } | null } {
  const id = insightBoardPointerId(board);
  if (board.kind === "dashboard" || widget === null) return { id, name, widget };
  // A widget of another template is no widget of this board.
  const found = curatedBoardWidgetById(widget.id);
  const key = found?.templateId === board.id ? found.widget.key : undefined;
  return { id, name, widget: key === undefined ? null : { id: key, name: widget.name } };
}

/** A board or widget name as a pointer keeps it: one line, within the pointer's limit. */
export function pointerName({ name, fallback }: { name: string; fallback: string }): string {
  const clean = name.replace(/\s+/g, " ").trim().slice(0, MAX_POINTER_NAME_LENGTH).trim();
  return clean.length > 0 ? clean : fallback;
}

type BoardInsights = Readonly<{
  entries: readonly InsightEntry[];
  boardId: string;
  slot: number;
  /** `release_insight_actions` for the project: off, a stored postponement holds nothing open. */
  actionsEnabled: boolean;
}>;

/**
 * The person's insights a finding of this run may repeat: on this board, filed before the
 * run, and open at the run's slot or marked done. Newest first. An expired one is no match,
 * so its finding is filed as news. A renewal keeps an open one open, so a retry reads the same.
 */
export function matchableInsightsOfBoard({
  entries,
  boardId,
  slot,
  actionsEnabled,
}: BoardInsights): InsightEntry[] {
  return entries
    .filter(
      (entry) =>
        entry.board?.id === boardId &&
        entry.filedAt < slot &&
        insightFolder({ entry, now: slot, actionsOn: actionsEnabled }) !== "stale",
    )
    .toSorted((a, b) => b.filedAt - a.filedAt || a.id.localeCompare(b.id));
}

/** The ones a brief lists: those of the above still in the person's inbox. */
export function openInsightsOfBoard(input: BoardInsights): InsightEntry[] {
  return matchableInsightsOfBoard(input).filter((entry) => entry.archivedAt === null);
}

/** What a run does with one finding: files it as a new insight, or renews the one it repeats. */
type RunFindingAct<Finding> =
  | Readonly<{ kind: "file"; finding: Finding; position: number }>
  | Readonly<{ kind: "renew"; finding: Finding; insight: InsightEntry }>;

/**
 * Decides each finding in the answer's order: it repeats the insight its `renews` names, else
 * the newest with its key, never one matched by its words. Dropped: a repeat of an insight
 * marked done, and a second finding for one insight or one key. `position` names a new id.
 */
export function decideRunFindings<
  Finding extends Readonly<{ findingKey: string | null; renews: string | null }>,
>({
  findings,
  insights,
}: {
  findings: readonly Finding[];
  /** What {@link matchableInsightsOfBoard} answers. */
  insights: readonly InsightEntry[];
}): RunFindingAct<Finding>[] {
  const taken = { insights: new Set<string>(), keys: new Set<string>() };
  return findings.flatMap((finding, position): RunFindingAct<Finding>[] => {
    const { findingKey: key, renews } = finding;
    const insight =
      insights.find((candidate) => candidate.id === renews) ??
      insights.find((candidate) => key !== null && candidate.findingKey === key);
    const repeatsThisAnswer =
      (insight !== undefined && taken.insights.has(insight.id)) ||
      (key !== null && taken.keys.has(key));
    if (insight) taken.insights.add(insight.id);
    if (key !== null) taken.keys.add(key);
    if (repeatsThisAnswer) return [];
    if (!insight) return [{ kind: "file", finding, position }];
    // Done, often by acting on it: finding it again is not news, and the run stays quiet.
    return insight.archivedAt === null ? [{ kind: "renew", finding, insight }] : [];
  });
}
