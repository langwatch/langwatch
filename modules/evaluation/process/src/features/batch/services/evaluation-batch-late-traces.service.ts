import type {
  AnalyticsApi,
  LangWatchQLRunCaller,
  LangWatchQLTimeWindow,
} from "@langwatch/analytics-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import { LATE_TRACE_LIMIT_MS, type LateArrival, type TraceApi } from "@langwatch/trace-contract";

import type {
  BatchWindowRecord,
  EvaluationBatchWindowRepository,
} from "../../../repositories/evaluation-batch-window.repository.ts";
import type { OnlineEvaluationResultsRepository } from "../../../repositories/online-evaluation-results.repository.ts";
import {
  BATCH_KEYS_PER_PASS,
  BATCH_MAX_ITEMS,
  batchRunsTopicClustering,
  batchTimeWindowOf,
  batchTraceConversationsQueryOf,
  type BatchWindow,
  type BatchWindowStatus,
} from "../../../rules/evaluation-batch.rules.ts";
import { DRAFT_CONVERSATION_KEY } from "../../../rules/evaluation-draft-test.rules.ts";
import {
  BatchWindowHaltedError,
  EvaluationBatchPageService,
  type PassCaller,
} from "./evaluation-batch-page.service.ts";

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
    "findEndingAfter" | "addLateItems" | "markLateRead"
  >;
  traces: Pick<TraceApi, "findLateArrivals">;
  results: Pick<
    OnlineEvaluationResultsRepository,
    "findBatchTraceIds" | "findBatchConversationIds"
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
  }) => Promise<void>;
}>;

/**
 * Each window with its late traces, as far as one read reached: a full read stops in its last
 * window. The next run goes on there, unless the read held that one window alone.
 */
function windowsOf({
  open,
  arrivals,
}: {
  open: readonly BatchWindowRecord[];
  arrivals: readonly LateArrival[];
}): { window: BatchWindowRecord; late: string[]; isWhole: boolean }[] {
  const isFull = arrivals.length >= LATE_ARRIVALS_PER_READ;
  const cutAt = isFull ? arrivals.at(-1)?.windowEndMs : undefined;
  const isOneWindow = arrivals[0]?.windowEndMs === cutAt;
  if (cutAt !== undefined && isOneWindow) {
    const { projectId, monitorId } = open[0]!;
    logger.warn(
      { projectId, monitorId, periodEndMs: cutAt },
      "A batch window has more late traces than one run reads; the rest are left",
    );
  }
  return open
    .filter(({ periodEndMs }) => cutAt === undefined || periodEndMs <= cutAt)
    .map((window) => ({
      window,
      late: arrivals
        .filter(({ windowEndMs }) => windowEndMs === window.periodEndMs)
        .map(({ traceId }) => traceId),
      isWhole: window.periodEndMs !== cutAt || isOneWindow,
    }));
}

/** What a row counts as: its conversation in an evaluation over conversations, else its trace. */
function itemOf({
  row,
  conversations,
  byConversation,
}: {
  row: Readonly<Record<string, unknown>>;
  conversations: ReadonlyMap<string, string>;
  byConversation: boolean;
}): string {
  const traceId = String(row.TraceId);
  if (!byConversation) return traceId;
  const conversationId = row[DRAFT_CONVERSATION_KEY];
  return typeof conversationId === "string"
    ? conversationId
    : (conversations.get(traceId) ?? traceId);
}

/**
 * Judges the traces that arrived after their window ran, in that window. Each due run goes on from
 * where the last one finished that window, so traces a spent cap or a failed read left out are
 * judged by the next run that can. ADR-261 §11.
 * @see modules/evaluation/specs/online-evaluation-late-traces.feature
 */
export class EvaluationBatchLateTracesService {
  static create(deps: EvaluationBatchLateTracesDeps): EvaluationBatchLateTracesService {
    return new EvaluationBatchLateTracesService(deps);
  }

  private readonly pages: EvaluationBatchPageService;

  private constructor(private readonly deps: EvaluationBatchLateTracesDeps) {
    this.pages = EvaluationBatchPageService.create(deps);
  }

  /**
   * A refused read halts the run, so the window that is due waits for the next tick with the late
   * traces. Any other failure leaves only the late traces.
   */
  async judge(input: LateTracesInput): Promise<void> {
    const { projectId, id: monitorId } = input.monitor;
    if (batchRunsTopicClustering(input.monitor)) return;
    try {
      await this.judgeWindows(input);
    } catch (error) {
      if (error instanceof BatchWindowHaltedError) throw error;
      logger.error(
        { projectId, monitorId, error: error instanceof Error ? error.message : String(error) },
        "The late traces of a batch evaluation could not be judged",
      );
    }
  }

  private async judgeWindows(input: LateTracesInput): Promise<void> {
    const { projectId, id: monitorId } = input.monitor;
    const open = await this.openWindows(input);
    if (open.length === 0 || (await input.isSpent())) return;
    const arrivals = await this.deps.traces.findLateArrivals({
      projectId,
      windows: open.map((window) => ({
        startMs: window.periodStartMs,
        endMs: window.periodEndMs,
        readAtMs: window.lateReadAtMs ?? window.startedAtMs,
      })),
      limit: LATE_ARRIVALS_PER_READ,
    });
    const finished: number[] = [];
    try {
      for (const { window, late, isWhole } of windowsOf({ open, arrivals })) {
        if ((await this.judgeWindow({ input, window, late })) === "spent") return;
        if (isWhole) finished.push(window.periodEndMs);
      }
    } finally {
      const readAtMs = input.nowMs;
      const marked = { projectId, monitorId, periodEndsMs: finished, readAtMs };
      await this.deps.windows.markLateRead(marked);
    }
  }

  /**
   * The windows that may still get a late trace: read to their end, with room, and not judged up
   * to three days past it. A window of an older release counts only within those three days.
   */
  private async openWindows({
    monitor,
    latestEndMs,
  }: LateTracesInput): Promise<BatchWindowRecord[]> {
    const recorded = await this.deps.windows.findEndingAfter({
      projectId: monitor.projectId,
      monitorId: monitor.id,
      afterMs: latestEndMs - LATE_RETRY_MS,
    });
    return recorded.filter(({ status, sent, lateReadAtMs, periodEndMs }) => {
      if (!READ_STATUSES.includes(status) || sent >= BATCH_MAX_ITEMS) return false;
      return (lateReadAtMs ?? latestEndMs) < periodEndMs + LATE_TRACE_LIMIT_MS;
    });
  }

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
    const size = byConversation ? BATCH_KEYS_PER_PASS.conversations : BATCH_KEYS_PER_PASS.traces;
    let room = BATCH_MAX_ITEMS - window.sent;
    for (let from = 0; from < late.length && room > 0; from += size) {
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
      room -= await this.judgePage({ input, window, traceIds: pending, room });
    }
    return "done";
  }

  /** Sends the page's matching rows until `room` new ones are in the window; returns how many. */
  private async judgePage({
    input,
    window,
    traceIds,
    room,
  }: {
    input: LateTracesInput;
    window: BatchWindowRecord;
    traceIds: readonly string[];
    room: number;
  }): Promise<number> {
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
    const { projectId, monitorId, periodEndMs } = window;
    const items = rows.map((row) => itemOf({ row, conversations, byConversation }));
    const judged = byConversation ? await this.judgedConversations({ window, items }) : new Set();
    let added = 0;
    for (let from = 0; from < rows.length && added < room;) {
      const next = rows.slice(from, from + room - added);
      const sent: string[] = [];
      try {
        for (const [index, row] of next.entries()) {
          await send({ window: batchWindow, row, conversations });
          sent.push(items[from + index]!);
        }
      } finally {
        added += await this.deps.windows.addLateItems({
          projectId,
          monitorId,
          periodEndMs,
          items: sent.filter((item) => !judged.has(item)),
        });
      }
      from += next.length;
    }
    return added;
  }

  /** The conversations the window has a result of, which a new one replaces: read before a send. */
  private async judgedConversations({
    window: { projectId, monitorId, periodEndMs },
    items,
  }: {
    window: BatchWindowRecord;
    items: readonly string[];
  }): Promise<Set<string>> {
    const query = { tenantId: projectId, monitorId, periodEndMs, conversationIds: items };
    return new Set(await this.deps.results.findBatchConversationIds(query));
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
