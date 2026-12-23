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
  BATCH_STALE_RUNNING_MS,
  batchRunsTopicClustering,
  batchTimeWindowOf,
  batchTraceConversationsQueryOf,
  type BatchWindow,
  type BatchWindowStatus,
} from "../../../rules/evaluation-batch.rules.ts";
import {
  BatchWindowHaltedError,
  EvaluationBatchPageService,
  type PassCaller,
} from "./evaluation-batch-page.service.ts";

const logger = createLogger("langwatch:evaluation:batch-late-traces");

/** A window read to its end or its limit; any other is running or stopped part way. */
const READ_STATUSES: readonly BatchWindowStatus[] = ["judged", "capped", "limited"];

type EvaluationBatchLateTracesDeps = Readonly<{
  windows: Pick<EvaluationBatchWindowRepository, "findEndingAfter" | "addItems">;
  traces: Pick<TraceApi, "findLateArrivals">;
  results: Pick<OnlineEvaluationResultsRepository, "findBatchTraceIds">;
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
 * Judges the traces that arrived after their window ran, in that window. Each due run looks at
 * the windows that ended up to three days before the one before it: every window a trace that
 * arrived since then may have started in. ADR-261 §11.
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
    const { monitor, latestEndMs } = input;
    const recorded = await this.deps.windows.findEndingAfter({
      projectId: monitor.projectId,
      monitorId: monitor.id,
      afterMs: latestEndMs - LATE_TRACE_LIMIT_MS,
    });
    const read = recorded.filter(({ status }) => READ_STATUSES.includes(status));
    const open = read.filter(({ sent }) => sent < BATCH_MAX_ITEMS);
    if (open.length === 0) return;
    const arrivals = await this.arrivalsOf({ projectId: monitor.projectId, read, open });
    for (const window of open) {
      const late = arrivals
        .filter(({ windowEndMs }) => windowEndMs === window.periodEndMs)
        .slice(0, BATCH_MAX_ITEMS - window.sent);
      if ((await this.judgeWindow({ input, window, late })) === "spent") return;
    }
  }

  /**
   * The traces stored after their window was read and since the last run, which looked for the
   * ones before it. An hour of overlap covers a run that read several windows one after another.
   */
  private async arrivalsOf({
    projectId,
    read,
    open,
  }: {
    projectId: string;
    read: readonly BatchWindowRecord[];
    open: readonly BatchWindowRecord[];
  }): Promise<LateArrival[]> {
    const lastRunMs = Math.max(...read.map(({ startedAtMs }) => startedAtMs));
    const arrivals = await this.deps.traces.findLateArrivals({
      projectId,
      windows: open.map((window) => ({
        startMs: window.periodStartMs,
        endMs: window.periodEndMs,
        readAtMs: Math.max(window.startedAtMs, lastRunMs - BATCH_STALE_RUNNING_MS),
      })),
      limit: BATCH_MAX_ITEMS,
    });
    if (arrivals.length >= BATCH_MAX_ITEMS) {
      logger.warn({ projectId }, "More late traces than a batch window judges; the rest are left");
    }
    return arrivals;
  }

  private async judgeWindow({
    input,
    window,
    late,
  }: {
    input: LateTracesInput;
    window: BatchWindowRecord;
    late: readonly LateArrival[];
  }): Promise<"done" | "spent"> {
    const { monitor, byConversation } = input;
    const size = byConversation ? BATCH_KEYS_PER_PASS.conversations : BATCH_KEYS_PER_PASS.traces;
    for (let from = 0; from < late.length; from += size) {
      const traceIds = late.slice(from, from + size).map(({ traceId }) => traceId);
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
      await this.judgePage({ input, window, traceIds: pending });
    }
    return "done";
  }

  /** Sends the page's matching rows, and adds the sent ones to the window's counts. */
  private async judgePage({
    input,
    window,
    traceIds,
  }: {
    input: LateTracesInput;
    window: BatchWindowRecord;
    traceIds: readonly string[];
  }): Promise<void> {
    const { monitor, sql, byConversation, admit, send } = input;
    const { project, protections } = await admit();
    const passCaller = { project, protections, isInstantEvalsEnabled: false as const };
    const batchWindow = { startMs: window.periodStartMs, endMs: window.periodEndMs };
    const timeWindow = batchTimeWindowOf(batchWindow);
    const keys = byConversation
      ? await this.conversationKeysOf({ passCaller, traceIds, timeWindow })
      : traceIds.map((TraceId) => ({ TraceId }));
    if (keys.length === 0) return;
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
    let count = 0;
    try {
      for (const row of rows) {
        await send({ window: batchWindow, row, conversations });
        count += 1;
      }
    } finally {
      if (count > 0) {
        const { projectId, monitorId, periodEndMs } = window;
        await this.deps.windows.addItems({ projectId, monitorId, periodEndMs, count });
      }
    }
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
