import { nowInstant } from "@langwatch/time";
import type {
  TraceConversationPresence,
  TraceTopicAssignmentPage,
  TraceTopicAssignmentPageInput,
  TraceTopicClusteringCounts,
  TraceTopicClusteringPage,
  TraceTopicClusteringPageInput,
  TraceTopicClusteringTrace,
  TraceTopicLabelCounts,
  TraceTopicLabelCountsInput,
  TraceTopicPresence,
} from "@langwatch/trace-contract";

import type {
  TraceClusteringSampleRepository,
  TraceClusteringSampleRow,
} from "../repositories/trace-clustering-sample.repository.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const RECENT_WINDOW_DAYS = 30;
/** The mode window reads light columns only, so it spans the project's whole year. */
const CLUSTERING_MODE_WINDOW_DAYS = 365;
/** The fetch window reads the heavy input column, so it stays on the hot tier. */
const CLUSTERING_FETCH_WINDOW_DAYS = 49;
const MAX_INPUT_CHARACTERS = 8192;
/** One run's repair of labels naming a missing topic; the surplus waits for the next run. */
const DANGLING_REPAIR_LIMIT = 2000;

/** The traces topic clustering counts and pages, read from trace's own summaries. */
export class TraceTopicClusteringReadService {
  static create(options: {
    repository: TraceClusteringSampleRepository;
    now?: () => number;
  }): TraceTopicClusteringReadService {
    return new TraceTopicClusteringReadService(
      options.repository,
      options.now ?? (() => nowInstant().epochMilliseconds),
    );
  }

  private constructor(
    private readonly repository: TraceClusteringSampleRepository,
    private readonly now: () => number,
  ) {}

  async readCounts(input: { projectId: string }): Promise<TraceTopicClusteringCounts> {
    const now = this.now();
    const counts = await this.repository.countTraces({
      tenantId: input.projectId,
      recentSinceMs: now - RECENT_WINDOW_DAYS * DAY_MS,
      windowStartMs: now - CLUSTERING_MODE_WINDOW_DAYS * DAY_MS,
    });

    return {
      totalTracesCount: counts.total,
      recentTracesCount: counts.recent,
      assignedTracesCount: counts.assigned,
    };
  }

  /** The hot tier's conversations by label, the window clustering pages and repairs. */
  async readLabelCounts(input: TraceTopicLabelCountsInput): Promise<TraceTopicLabelCounts> {
    const windowEndMs = this.now();
    const windowStartMs = windowEndMs - CLUSTERING_FETCH_WINDOW_DAYS * DAY_MS;
    const counted = await this.repository.countLabelsByWeek({
      tenantId: input.projectId,
      windowStartMs,
      windowEndMs,
      topicIds: input.topicIds,
      subtopicIds: input.subtopicIds,
    });
    const byWeek = new Map(counted.map((week) => [week.weekStartMs, week]));
    const weeks = TraceTopicClusteringReadService.weekStartsOf({ windowStartMs, windowEndMs }).map(
      (weekStartMs) =>
        byWeek.get(weekStartMs) ?? {
          weekStartMs,
          resolved: 0,
          dangling: 0,
          empty: 0,
          unlabelled: 0,
        },
    );
    return { windowStartMs, windowEndMs, weeks };
  }

  /** Every UTC Monday whose week touches the window, so a quiet week reads as zeros. */
  private static weekStartsOf({
    windowStartMs,
    windowEndMs,
  }: {
    windowStartMs: number;
    windowEndMs: number;
  }): number[] {
    const startDay = Math.floor(windowStartMs / DAY_MS);
    // Epoch day 0 was a Thursday, three days after a Monday.
    const mondayOffset = (startDay + 3) % 7;
    const starts: number[] = [];
    for (let at = (startDay - mondayOffset) * DAY_MS; at < windowEndMs; at += 7 * DAY_MS) {
      starts.push(at);
    }
    return starts;
  }

  async readPage(input: TraceTopicClusteringPageInput): Promise<TraceTopicClusteringPage> {
    const { topicIds, subtopicIds } = input;
    const hotTierStartMs = this.now() - CLUSTERING_FETCH_WINDOW_DAYS * DAY_MS;
    const knownTopics =
      input.isIncrementalProcessing && (topicIds.length > 0 || subtopicIds.length > 0);
    const windowEnd =
      input.occurredBeforeMs === undefined ? {} : { windowEndMs: input.occurredBeforeMs };
    const rawRows = await this.repository.findPageRows({
      tenantId: input.projectId,
      windowStartMs: Math.max(hotTierStartMs, input.occurredSinceMs ?? hotTierStartMs),
      ...windowEnd,
      ...(knownTopics ? { unassignedFrom: { topicIds, subtopicIds } } : {}),
      ...(input.searchAfter ? { searchAfter: input.searchAfter } : {}),
    });

    // The query drops its ORDER BY to avoid buffering, so the page order is restored here.
    const rows = TraceTopicClusteringReadService.firstPerTrace(
      rawRows.toSorted((a, b) => TraceTopicClusteringReadService.pageOrder(a, b)),
    );
    const repairRows =
      knownTopics && !input.searchAfter
        ? await this.findRepairRows({ input, hotTierStartMs, windowEnd })
        : [];
    const seen = new Set(rows.map((row) => row.traceId));
    const readRows = [...rows, ...repairRows.filter((row) => !seen.has(row.traceId))];
    const traces = readRows
      .map((row) => TraceTopicClusteringReadService.toTrace({ row, topicIds, subtopicIds }))
      .filter((trace): trace is TraceTopicClusteringTrace => trace !== null);
    const lastRow = rows[rows.length - 1];

    return {
      traces,
      lastSort: lastRow ? [lastRow.occurredAtMs, lastRow.traceId] : undefined,
      returnedCount: rows.length,
      occurredAtMsByTraceId: Object.fromEntries(
        readRows.map((row) => [row.traceId, row.occurredAtMs]),
      ),
      danglingByTraceId: knownTopics
        ? TraceTopicClusteringReadService.danglingLabels({ rows: readRows, topicIds, subtopicIds })
        : {},
    };
  }

  /** A separate bounded pass, once per run: it never moves the cursor the walk follows. */
  private async findRepairRows({
    input,
    hotTierStartMs,
    windowEnd,
  }: {
    input: TraceTopicClusteringPageInput;
    hotTierStartMs: number;
    windowEnd: { windowEndMs?: number };
  }): Promise<TraceClusteringSampleRow[]> {
    const rows = await this.repository.findPageRows({
      tenantId: input.projectId,
      windowStartMs: hotTierStartMs,
      ...windowEnd,
      danglingFrom: { topicIds: input.topicIds, subtopicIds: input.subtopicIds },
      limit: DANGLING_REPAIR_LIMIT,
    });
    return TraceTopicClusteringReadService.firstPerTrace(rows);
  }

  private static toTrace({
    row,
    topicIds,
    subtopicIds,
  }: {
    row: TraceClusteringSampleRow;
    topicIds: readonly string[];
    subtopicIds: readonly string[];
  }): TraceTopicClusteringTrace | null {
    const inputText = TraceTopicClusteringReadService.extractInput(row.computedInput);
    if (!inputText || inputText === "<empty>") return null;

    return {
      trace_id: row.traceId,
      input: inputText.slice(0, MAX_INPUT_CHARACTERS),
      topic_id: row.topicId && topicIds.includes(row.topicId) ? row.topicId : null,
      subtopic_id: row.subtopicId && subtopicIds.includes(row.subtopicId) ? row.subtopicId : null,
    };
  }

  /** Which side of a trace's label names a topic that is not stored; an empty label is the mark. */
  private static danglingLabels({
    rows,
    topicIds,
    subtopicIds,
  }: {
    rows: TraceClusteringSampleRow[];
    topicIds: readonly string[];
    subtopicIds: readonly string[];
  }): TraceTopicClusteringPage["danglingByTraceId"] {
    const dangling: Record<string, { topic: boolean; subtopic: boolean }> = {};
    for (const row of rows) {
      const topic = !!row.topicId && !topicIds.includes(row.topicId);
      const subtopic = !!row.subtopicId && !subtopicIds.includes(row.subtopicId);
      if (topic || subtopic) dangling[row.traceId] = { topic, subtopic };
    }
    return dangling;
  }

  /** One page of the traces that carry a topic, newest first; a full page names the next. */
  async readAssignmentPage(
    input: TraceTopicAssignmentPageInput,
  ): Promise<TraceTopicAssignmentPage> {
    const rows = await this.repository.findAssignedRows({
      tenantId: input.projectId,
      windowStartMs: input.occurredSinceMs,
      windowEndMs: input.occurredBeforeMs,
      ...(input.after ? { searchAfter: input.after } : {}),
      limit: input.limit,
    });
    const last = rows.at(-1);
    return {
      assignments: rows,
      next: last && rows.length >= input.limit ? [last.occurredAtMs, last.traceId] : undefined,
    };
  }

  /** Stops at the first traces that answer, so a project with many traces costs little. */
  async readTopicPresence(input: {
    projectId: string;
    occurredSinceMs: number;
    occurredBeforeMs: number;
  }): Promise<TraceTopicPresence> {
    const window = {
      tenantId: input.projectId,
      windowStartMs: input.occurredSinceMs,
      windowEndMs: input.occurredBeforeMs,
    };
    if (await this.repository.hasTopics(window)) return { hasTraces: true, hasTopics: true };
    return { hasTraces: await this.repository.hasTraces(window), hasTopics: false };
  }

  async readConversationPresence(input: {
    projectId: string;
    occurredSinceMs: number;
    occurredBeforeMs: number;
  }): Promise<TraceConversationPresence> {
    const hasConversations = await this.repository.hasConversations({
      tenantId: input.projectId,
      windowStartMs: input.occurredSinceMs,
      windowEndMs: input.occurredBeforeMs,
    });
    return { hasConversations };
  }

  /** OccurredAt descending, then TraceId ascending: the cursor's order. */
  private static pageOrder(a: TraceClusteringSampleRow, b: TraceClusteringSampleRow): number {
    if (a.occurredAtMs !== b.occurredAtMs) return b.occurredAtMs - a.occurredAtMs;
    if (a.traceId < b.traceId) return -1;
    if (a.traceId > b.traceId) return 1;
    return 0;
  }

  /** De-duplicated here, not in SQL: the per-key SQL dedup reads heavy columns whole-granule. */
  private static firstPerTrace(rows: TraceClusteringSampleRow[]): TraceClusteringSampleRow[] {
    const seen = new Set<string>();
    return rows.filter((row) => {
      if (seen.has(row.traceId)) return false;
      seen.add(row.traceId);
      return true;
    });
  }

  private static extractInput(computedInput: string | null): string {
    if (!computedInput) return "<empty>";

    try {
      const parsed = JSON.parse(computedInput);
      if (typeof parsed === "string") return parsed || "<empty>";
      if (typeof parsed?.value === "string") {
        return TraceTopicClusteringReadService.unwrapInnerInput(parsed.value) || "<empty>";
      }
      if (typeof parsed?.input === "string") return parsed.input || "<empty>";
      return typeof parsed === "object" ? JSON.stringify(parsed) : String(parsed) || "<empty>";
    } catch {
      return computedInput || "<empty>";
    }
  }

  private static unwrapInnerInput(value: string): string {
    try {
      const inner = JSON.parse(value);
      if (typeof inner?.input === "string" && inner.input.length > 0) return inner.input;
    } catch {
      return value;
    }
    return value;
  }
}
