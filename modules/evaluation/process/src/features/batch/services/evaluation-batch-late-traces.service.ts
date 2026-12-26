import type {
  AnalyticsApi,
  LangWatchQLRunCaller,
  LangWatchQLTimeWindow,
} from "@langwatch/analytics-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import { LATE_TRACE_LIMIT_MS, type LateArrival, type TraceApi } from "@langwatch/trace-contract";

import {
  BATCH_WINDOWS_ENDING_LIMIT,
  type BatchWindowRecord,
  type EvaluationBatchWindowRepository,
} from "../../../repositories/evaluation-batch-window.repository.ts";
import type { OnlineEvaluationResultsRepository } from "../../../repositories/online-evaluation-results.repository.ts";
import {
  batchConversationOf,
  batchCountsConversations,
  batchItemKeyOf,
} from "../../../rules/evaluation-batch-item.rules.ts";
import {
  BATCH_KEYS_PER_PASS,
  BATCH_MAX_ITEMS,
  batchRunsTopicClustering,
  batchTimeWindowOf,
  batchTraceConversationsQueryOf,
  type BatchWindow,
  type BatchWindowStatus,
} from "../../../rules/evaluation-batch.rules.ts";
import { spendDayOf } from "../../../rules/online-evaluation-budget.rules.ts";
import {
  BatchWindowHaltedError,
  EvaluationBatchPageService,
  type PassCaller,
} from "./evaluation-batch-page.service.ts";
import { EvaluationBatchRefusedTracesService } from "./evaluation-batch-refused-traces.service.ts";

const logger = createLogger("langwatch:evaluation:batch-late-traces");

/** A window read to its end or its limit; any other is running or stopped part way. */
const READ_STATUSES: readonly BatchWindowStatus[] = ["judged", "capped", "limited"];

/** The most traces one run's read returns, judged ones and ones the query leaves out included. */
const LATE_ARRIVALS_PER_READ = 100_000;

/** How long a window waits for a run that can judge its late traces: a monthly one's next two. */
const LATE_RETRY_MS = 70 * 24 * 60 * 60 * 1000;

type EvaluationBatchLateTracesDeps = Readonly<{
  windows: Pick<
    EvaluationBatchWindowRepository,
    | "findEndingAfter"
    | "addLateItems"
    | "findLateItems"
    | "findEndsWithLateItems"
    | "markLateRead"
    | "saveLateCursor"
  >;
  traces: Pick<TraceApi, "findLateArrivals">;
  results: Pick<
    OnlineEvaluationResultsRepository,
    "findBatchTraceIds" | "findBatchConversationIds" | "findBatchCounts" | "findBatchCappedTraceIds"
  >;
  analytics: Pick<
    AnalyticsApi,
    "validateLangWatchQL" | "executeLangWatchQL" | "hydrateLangWatchQLTextPage"
  >;
}>;

/** One evaluation's late traces to judge, with what its batch run already resolved. */
export type LateTracesInput = Readonly<{
  monitor: Pick<
    MonitorWithEvaluator,
    "id" | "projectId" | "checkType" | "parameters" | "evaluator"
  >;
  sql: string;
  byConversation: boolean;
  /** The end of the latest window recorded before this run. */
  latestEndMs: number;
  nowMs: number;
  /** The caller, within the project's per-minute LangWatchQL limit. */
  admit: () => Promise<LangWatchQLRunCaller>;
  /** Whether a spent daily cap or budget stops the evaluation. */
  isSpent: () => Promise<boolean>;
  send: (input: {
    window: BatchWindow;
    row: Readonly<Record<string, unknown>>;
    conversations: ReadonlyMap<string, string>;
    /** The day a trace that a spent limit refused is sent again, which names its new job. */
    retryDay?: string;
  }) => Promise<void>;
}>;

/** One window's late traces to read and send, up to `room` items it does not hold yet. */
type LatePage = Readonly<{
  input: LateTracesInput;
  window: BatchWindowRecord;
  traceIds: readonly string[];
  room: number;
  /** The late items the window's counts hold; a page adds its own. */
  held: Set<string>;
  retryDay?: string;
}>;

/**
 * Each window with its late traces, as far as one read reached: a full read stops in its last
 * window, after `stoppedAfter`, and the next run goes on there.
 */
function windowsOf({
  open,
  arrivals,
}: {
  open: readonly BatchWindowRecord[];
  arrivals: readonly LateArrival[];
}): { window: BatchWindowRecord; late: string[]; stoppedAfter: string | undefined }[] {
  const last = arrivals.length >= LATE_ARRIVALS_PER_READ ? arrivals.at(-1) : undefined;
  return open
    .filter(({ periodEndMs }) => last === undefined || periodEndMs <= last.windowEndMs)
    .map((window) => ({
      window,
      late: arrivals
        .filter(({ windowEndMs }) => windowEndMs === window.periodEndMs)
        .map(({ traceId }) => traceId),
      stoppedAfter: window.periodEndMs === last?.windowEndMs ? last.traceId : undefined,
    }));
}

/**
 * Judges the traces that arrived after their window ran, in that window. Each due run goes on from
 * where the last one finished that window, so traces a spent cap or a failed read left out, or a
 * spent cap refused after they were sent, are judged by the next run that can. ADR-261 §11.
 * @see modules/evaluation/specs/online-evaluation-late-traces.feature
 */
export class EvaluationBatchLateTracesService {
  static create(deps: EvaluationBatchLateTracesDeps): EvaluationBatchLateTracesService {
    return new EvaluationBatchLateTracesService(deps);
  }

  private readonly pages: EvaluationBatchPageService;
  private readonly refused: EvaluationBatchRefusedTracesService;

  private constructor(private readonly deps: EvaluationBatchLateTracesDeps) {
    this.pages = EvaluationBatchPageService.create(deps);
    this.refused = EvaluationBatchRefusedTracesService.create(deps);
  }

  /**
   * Judges the traces not sent yet, before the window that is due. A refused read halts the run, so
   * that window waits for the next tick with them. Any other failure leaves only the late traces.
   */
  async judge(input: LateTracesInput): Promise<void> {
    await this.attempt({
      input,
      failure: "The late traces of a batch evaluation could not be judged",
      work: () => this.judgeWindows(input),
    });
  }

  /**
   * Sends again the late traces a spent cap or budget refused, after the window that is due, so
   * they take only what its own traces left of the day's cap.
   */
  async judgeRefused(input: LateTracesInput): Promise<void> {
    await this.attempt({
      input,
      failure: "The late traces a spent limit refused could not be judged again",
      work: async () => {
        const read = await this.readWindows(input);
        if (read.length === 0 || (await input.isSpent())) return;
        await this.sendRefused({ input, read });
      },
    });
  }

  /** Logs a failure and goes on, unless the project's query limit halted the run. */
  private async attempt({
    input: { monitor },
    failure,
    work,
  }: {
    input: LateTracesInput;
    failure: string;
    work: () => Promise<void>;
  }): Promise<void> {
    if (batchRunsTopicClustering(monitor)) return;
    try {
      await work();
    } catch (error) {
      if (error instanceof BatchWindowHaltedError) throw error;
      const { projectId, id: monitorId } = monitor;
      logger.error(
        { projectId, monitorId, error: error instanceof Error ? error.message : String(error) },
        failure,
      );
    }
  }

  private async judgeWindows(input: LateTracesInput): Promise<void> {
    const { projectId } = input.monitor;
    const read = await this.readWindows(input);
    if (read.length === 0 || (await input.isSpent())) return;
    const open = read.filter((window) => this.isOpen({ window, input }));
    if (open.length === 0) return;
    const arrivals = await this.deps.traces.findLateArrivals({
      projectId,
      windows: open.map((window) => ({
        startMs: window.periodStartMs,
        endMs: window.periodEndMs,
        readAtMs: window.lateReadAtMs ?? window.startedAtMs,
        ...(window.lateCursor ? { afterTraceId: window.lateCursor.afterTraceId } : {}),
      })),
      limit: LATE_ARRIVALS_PER_READ,
    });
    const finished: BatchWindowRecord[] = [];
    try {
      for (const { window, late, stoppedAfter } of windowsOf({ open, arrivals })) {
        if ((await this.judgeWindow({ input, window, late })) === "spent") return;
        if (stoppedAfter === undefined) {
          finished.push(window);
          continue;
        }
        await this.saveCursor({ input, window, afterTraceId: stoppedAfter });
      }
    } finally {
      await this.markRead({ input, finished });
    }
  }

  /** Where the next run goes on in the window; its mark waits for the read to end. */
  private async saveCursor({
    input: { nowMs },
    window: { projectId, monitorId, periodEndMs, lateCursor },
    afterTraceId,
  }: {
    input: LateTracesInput;
    window: BatchWindowRecord;
    afterTraceId: string;
  }): Promise<void> {
    const cursor = { afterTraceId, sinceMs: lateCursor?.sinceMs ?? nowMs };
    await this.deps.windows.saveLateCursor({ projectId, monitorId, periodEndMs, cursor });
  }

  /** Marks each window up to when its read began, so what arrived during a long one is read. */
  private async markRead({
    input: { monitor, nowMs },
    finished,
  }: {
    input: LateTracesInput;
    finished: readonly BatchWindowRecord[];
  }): Promise<void> {
    const endsByStart = new Map<number, number[]>();
    for (const { periodEndMs, lateCursor } of finished) {
      const readAtMs = lateCursor?.sinceMs ?? nowMs;
      endsByStart.set(readAtMs, [...(endsByStart.get(readAtMs) ?? []), periodEndMs]);
    }
    for (const [readAtMs, periodEndsMs] of endsByStart) {
      const key = { projectId: monitor.projectId, monitorId: monitor.id };
      await this.deps.windows.markLateRead({ ...key, periodEndsMs, readAtMs });
    }
  }

  /**
   * Whether the window may still get a late trace: not judged up to three days past its end. A
   * window of an older release counts only within those three days.
   */
  private isOpen({
    window: { lateReadAtMs, periodEndMs },
    input: { latestEndMs },
  }: {
    window: BatchWindowRecord;
    input: LateTracesInput;
  }): boolean {
    return (lateReadAtMs ?? latestEndMs) < periodEndMs + LATE_TRACE_LIMIT_MS;
  }

  /** The evaluation's windows of the last 70 days that were read to their end or their limit. */
  private async readWindows({
    monitor,
    latestEndMs,
  }: LateTracesInput): Promise<BatchWindowRecord[]> {
    const read: BatchWindowRecord[] = [];
    let afterMs: number | undefined = latestEndMs - LATE_RETRY_MS;
    while (afterMs !== undefined) {
      const recorded: BatchWindowRecord[] = await this.deps.windows.findEndingAfter({
        projectId: monitor.projectId,
        monitorId: monitor.id,
        afterMs,
      });
      read.push(...recorded.filter(({ status }) => READ_STATUSES.includes(status)));
      const isFull = recorded.length >= BATCH_WINDOWS_ENDING_LIMIT;
      afterMs = isFull ? recorded.at(-1)?.periodEndMs : undefined;
    }
    return read;
  }

  /**
   * The refused traces' window counts them already, and may be read up to its end, so its mark does
   * not say they wait.
   */
  private async sendRefused({
    input,
    read,
  }: {
    input: LateTracesInput;
    read: readonly BatchWindowRecord[];
  }): Promise<void> {
    const { byConversation, nowMs } = input;
    const size = byConversation ? BATCH_KEYS_PER_PASS.conversations : BATCH_KEYS_PER_PASS.traces;
    const { day: retryDay } = spendDayOf(nowMs);
    for (const { window, held, refused } of await this.refused.findWindows(read)) {
      for (let from = 0; from < refused.length; from += size) {
        if (await input.isSpent()) return;
        const traceIds = refused.slice(from, from + size);
        await this.judgePage({ input, window, traceIds, room: 0, held, retryDay });
      }
    }
  }

  /**
   * Judges the window page by page. When the query limit refuses a page, the next run goes on after
   * the last one read. A full window only sends again what it holds without a result.
   */
  private async judgeWindow({
    input,
    window,
    late,
  }: {
    input: LateTracesInput;
    window: BatchWindowRecord;
    late: readonly string[];
  }): Promise<"done" | "spent"> {
    const { monitor, byConversation } = input;
    if (late.length === 0) return "done";
    const size = byConversation ? BATCH_KEYS_PER_PASS.conversations : BATCH_KEYS_PER_PASS.traces;
    const held = new Set(await this.deps.windows.findLateItems(window));
    let room = BATCH_MAX_ITEMS - window.sent;
    for (let from = 0; from < late.length && (room > 0 || held.size > 0); from += size) {
      const traceIds = late.slice(from, from + size);
      const judged = new Set(
        await this.deps.results.findBatchTraceIds({
          tenantId: monitor.projectId,
          monitorId: monitor.id,
          periodEndMs: window.periodEndMs,
          traceIds,
        }),
      );
      const pending = traceIds.filter((id) => !judged.has(id));
      if (pending.length === 0) continue;
      if (await input.isSpent()) return "spent";
      try {
        room -= await this.judgePage({ input, window, traceIds: pending, room, held });
      } catch (error) {
        const afterTraceId = late[from - 1];
        if (error instanceof BatchWindowHaltedError && afterTraceId !== undefined) {
          await this.saveCursor({ input, window, afterTraceId });
        }
        throw error;
      }
    }
    return "done";
  }

  /**
   * Sends the page's matching rows, up to `room` the window does not hold; returns how many those
   * are. The window counts them first: a send that fails is tried again, and counts once.
   */
  private async judgePage({
    input,
    window,
    traceIds,
    room,
    held,
    retryDay,
  }: LatePage): Promise<number> {
    const { monitor, sql, byConversation, admit, send } = input;
    const { project, protections } = await admit();
    const passCaller = { project, protections, isInstantEvalsEnabled: false as const };
    const batchWindow = { startMs: window.periodStartMs, endMs: window.periodEndMs };
    const timeWindow = batchTimeWindowOf(batchWindow);
    const keys = byConversation
      ? await this.conversationKeysOf({ passCaller, traceIds, timeWindow })
      : traceIds.map((TraceId) => ({ TraceId }));
    if (keys.length === 0) return 0;
    const { rows, conversations } = await this.pages.read({
      admit,
      passCaller,
      sql,
      calls: this.deps.analytics.validateLangWatchQL({
        projectId: monitor.projectId,
        protections,
        sql,
        isInstantEvalsEnabled: false,
      }).appFunctions,
      keys,
      byConversation,
      timeWindow,
    });
    const { admitted, items, uncounted } = await this.admittedRows({
      window,
      rows,
      conversations,
      room,
      held,
    });
    const { projectId, monitorId, periodEndMs } = window;
    await this.deps.windows.addLateItems({
      projectId,
      monitorId,
      periodEndMs,
      items,
      uncounted,
      byConversation: batchCountsConversations(window),
    });
    for (const item of [...items, ...uncounted]) held.add(item);
    for (const row of admitted) {
      await send({ window: batchWindow, row, conversations, ...(retryDay ? { retryDay } : {}) });
    }
    return items.length;
  }

  /**
   * The rows to send, with the new items the window counts for them, and the conversations it has a
   * result of, which a new one replaces.
   */
  private async admittedRows({
    window,
    rows,
    conversations,
    room,
    held,
  }: Pick<LatePage, "window" | "room"> & {
    rows: readonly Readonly<Record<string, unknown>>[];
    conversations: ReadonlyMap<string, string>;
    held: ReadonlySet<string>;
  }) {
    const byConversation = batchCountsConversations(window);
    const keyed = rows.map((row) => {
      const conversationId = batchConversationOf({ row, conversations });
      const traceId = String(row.TraceId);
      return {
        row,
        item: batchItemKeyOf({ traceId, conversationId, byConversation }),
        conversationId,
      };
    });
    const ids = keyed.flatMap(({ item, conversationId }) =>
      byConversation && conversationId && !held.has(item) ? [conversationId] : [],
    );
    const judged = new Set(ids.length > 0 ? await this.judgedConversations({ window, ids }) : []);
    const items = new Set<string>();
    const uncounted = new Set<string>();
    const admitted: Readonly<Record<string, unknown>>[] = [];
    for (const { row, item, conversationId } of keyed) {
      const isNew = !held.has(item) && !items.has(item);
      const isJudged = isNew && judged.has(conversationId);
      if (isJudged) uncounted.add(item);
      else if (isNew && items.size < room) items.add(item);
      else if (isNew) continue;
      admitted.push(row);
    }
    return { admitted, items: [...items], uncounted: [...uncounted] };
  }

  private async judgedConversations({
    window: { projectId, monitorId, periodEndMs },
    ids,
  }: {
    window: BatchWindowRecord;
    ids: readonly string[];
  }): Promise<string[]> {
    const query = { tenantId: projectId, monitorId, periodEndMs, conversationIds: ids };
    return this.deps.results.findBatchConversationIds(query);
  }

  /**
   * Each late trace with its conversation, as a keys pass reads them. The page then returns a
   * conversation only under its latest trace, so one whose latest trace was judged stays as it is.
   */
  private async conversationKeysOf({
    passCaller,
    traceIds,
    timeWindow,
  }: {
    passCaller: PassCaller;
    traceIds: readonly string[];
    timeWindow: LangWatchQLTimeWindow;
  }): Promise<readonly Record<string, unknown>[]> {
    const { rows } = await this.deps.analytics.executeLangWatchQL({
      ...passCaller,
      ...batchTraceConversationsQueryOf(traceIds),
      timeWindow,
    });
    return rows;
  }
}
