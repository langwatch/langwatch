import type {
  AnalyticsApi,
  LangWatchQLRunCaller,
  LangWatchQLTextPage,
} from "@langwatch/analytics-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type {
  MonitorApi,
  MonitorMatchPlan,
  MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { TraceApi } from "@langwatch/trace-contract";

import type {
  EvaluationMicrobatchQueueRepository,
  MicrobatchMonitorKey,
} from "../../../repositories/evaluation-microbatch-queue.repository.ts";
import {
  asConversationEnd,
  conversationEndCheckOf,
  type ConversationEndCheck,
  conversationWindowOf,
  readsConversationsView,
  runsAtConversationLevel,
} from "../../../rules/evaluation-conversation.rules.ts";
import {
  MICROBATCH_PASS_SIZE,
  MICROBATCH_PASSES_PER_RUN,
  MICROBATCH_TICK_MS,
  matchedRowsByTrace,
  matchedVariablesOf,
  microbatchPassSplit,
  microbatchWindowOf,
  runsOnMicrobatch,
  unmatchedFate,
  type MicrobatchMatchedEvaluator,
  type MicrobatchQueuedTrace,
} from "../../../rules/evaluation-microbatch.rules.ts";
import type { EvaluationMicrobatchFlagService } from "./evaluation-microbatch-flag.service.ts";

const logger = createLogger("langwatch:evaluation:microbatch-run");

type QueuedTrace = Readonly<{ slot: string; entry: MicrobatchQueuedTrace }>;

/** A monitor the run checks: its statement and plan, and the evaluator version and settings. */
type MicrobatchMonitor = Readonly<{
  id: string;
  query: string;
  matchPlan: MonitorMatchPlan;
  evaluator: MicrobatchMatchedEvaluator | null;
  parameters: MonitorWithEvaluator["parameters"];
  /** At conversation level, how an arriving trace ends its conversation. */
  conversation?: Readonly<{ end: ConversationEndCheck }>;
}>;

type EvaluationMicrobatchRunDeps = Readonly<{
  queue: EvaluationMicrobatchQueueRepository;
  flag: Pick<EvaluationMicrobatchFlagService, "isOnStrictly">;
  monitors: Pick<MonitorApi, "findById">;
  analytics: Pick<
    AnalyticsApi,
    | "resolveApiKeyRunCaller"
    | "resolveProjectProtections"
    | "assertLangWatchQLWithinBounds"
    | "validateLangWatchQL"
    | "hydrateLangWatchQLTextPage"
  >;
  traces: Pick<TraceApi, "findExistingTraceIds">;
  /** Sends executeEvaluation for a matched trace, under the micro-batch's job id. */
  dispatch: (data: ExecuteEvaluationCommandData) => Promise<void>;
  now?: () => number;
}>;

/**
 * A pass that could not ask at all: the project is past its per-minute LangWatchQL limit or its
 * caller could not be resolved. The run stops; its traces stay due and count no tick.
 */
class MicrobatchRunHaltedError extends Error {
  constructor(readonly reason: unknown) {
    super(reason instanceof Error ? reason.message : String(reason));
    this.name = "MicrobatchRunHaltedError";
  }
}

/** What one pass did with its traces. */
type PassOutcome = Readonly<{
  matched: number;
  left: number;
  retried: number;
  expired: number;
  /** Matched but not sent; kept for the next tick without counting one. */
  unsent: number;
}>;

type PassInput = Readonly<{
  key: MicrobatchMonitorKey;
  monitor: MicrobatchMonitor;
  traces: readonly QueuedTrace[];
  startedAt: number;
  callerOf: () => Promise<LangWatchQLRunCaller>;
}>;

/**
 * One project's micro-batch run: each monitor's due traces, checked with a page pass of its stored
 * statement as the project, matched traces judged, the rest let go or kept for the next tick.
 * ADR-246. @see modules/evaluation/specs/online-evaluation-microbatch.feature
 */
export class EvaluationMicrobatchRunService {
  static create(deps: EvaluationMicrobatchRunDeps): EvaluationMicrobatchRunService {
    return new EvaluationMicrobatchRunService(deps);
  }

  private constructor(private readonly deps: EvaluationMicrobatchRunDeps) {}

  /** The projects holding queued traces, for the tick to send one run each. */
  listQueuedProjects({ limit }: { limit: number }): Promise<string[]> {
    return this.deps.queue.findProjects({ limit });
  }

  async runProject({ projectId }: { projectId: string }): Promise<void> {
    const startedAt = this.now();
    const monitorIds = await this.deps.queue.findMonitors({ projectId });
    // Off and unreadable look alike from a cached flag store, so neither clears the queues: they
    // expire with the queue TTL, and the project leaves the list once they have.
    const isOn = monitorIds.length > 0 && (await this.flagOf(projectId)) === true;
    if (!isOn) {
      await this.deps.queue.settleProject({ projectId, now: this.now() });
      return;
    }
    let caller: Promise<LangWatchQLRunCaller> | undefined;
    const callerOf = () => (caller ??= this.callerOf(projectId));
    for (const monitorId of monitorIds) {
      const key = { projectId, monitorId };
      try {
        const monitor = await this.runnableMonitor(key);
        if (!monitor) {
          await this.deps.queue.clearMonitor(key);
          continue;
        }
        await this.drainMonitor({ key, monitor, startedAt, callerOf });
        await this.deps.queue.settleMonitor(key);
      } catch (error) {
        if (error instanceof MicrobatchRunHaltedError) {
          logger.warn(
            { projectId, monitorId, error: error.message },
            "The project's micro-batch run stopped before it could read; its traces stay due",
          );
          break;
        }
        logger.error(
          { projectId, monitorId, error: error instanceof Error ? error.message : String(error) },
          "An online evaluation's micro-batch run failed; its traces stay queued",
        );
      }
    }
    await this.deps.queue.settleProject({ projectId, now: this.now() });
  }

  /** The flag, or undefined when it cannot be read: the traces then wait, never cleared. */
  private async flagOf(projectId: string): Promise<boolean | undefined> {
    try {
      return await this.deps.flag.isOnStrictly(projectId);
    } catch (error) {
      logger.warn(
        { projectId, error: error instanceof Error ? error.message : String(error) },
        "Could not read whether the project runs the micro-batch; its traces stay queued",
      );
      return undefined;
    }
  }

  /** The monitor, when it still runs on the micro-batch: on, per message, a micro-batch plan. */
  private async runnableMonitor({
    projectId,
    monitorId,
  }: MicrobatchMonitorKey): Promise<MicrobatchMonitor | undefined> {
    const monitor = await this.deps.monitors.findById({ projectId, id: monitorId });
    if (!monitor?.enabled || monitor.executionMode !== "ON_MESSAGE") return undefined;
    const atConversationLevel =
      runsAtConversationLevel(monitor) && readsConversationsView(monitor.query);
    const { query, matchPlan } = monitor;
    if (!query || !matchPlan) return undefined;
    if (!runsOnMicrobatch(monitor) && !atConversationLevel) return undefined;
    return {
      id: monitor.id,
      query,
      matchPlan,
      evaluator: monitor.evaluator
        ? { id: monitor.evaluator.id, version: monitor.evaluator.version ?? null }
        : null,
      parameters: monitor.parameters,
      ...(atConversationLevel
        ? {
            conversation: {
              end: conversationEndCheckOf(monitor.endRule),
            },
          }
        : {}),
    };
  }

  private async callerOf(projectId: string): Promise<LangWatchQLRunCaller> {
    const [project, protections] = await Promise.all([
      this.deps.analytics.resolveApiKeyRunCaller({ projectId }),
      this.deps.analytics.resolveProjectProtections({ projectId }),
    ]);
    return { project, protections };
  }

  /** Up to a few passes of the oldest due traces; a pass short of the size ends the run. */
  private async drainMonitor({
    key,
    monitor,
    startedAt,
    callerOf,
  }: {
    key: MicrobatchMonitorKey;
    monitor: MicrobatchMonitor;
    startedAt: number;
    callerOf: () => Promise<LangWatchQLRunCaller>;
  }): Promise<void> {
    for (let pass = 0; pass < MICROBATCH_PASSES_PER_RUN; pass++) {
      const due = await this.deps.queue.takeDue({
        ...key,
        now: startedAt,
        limit: MICROBATCH_PASS_SIZE,
      });
      const unreadable = due.filter((queued) => !queued.entry).map((queued) => queued.slot);
      await this.deps.queue.remove({ ...key, slots: unreadable });
      const read = due.filter((queued): queued is QueuedTrace => queued.entry !== undefined);
      const carried = read.filter((queued) => queued.entry.data.microbatch !== undefined);
      await this.send({
        key,
        startedAt,
        matches: carried.map((trace) => ({ trace, data: trace.entry.data })),
      });
      const traces = read.filter((queued) => queued.entry.data.microbatch === undefined);
      if (traces.length > 0 && monitor.conversation) {
        await this.runConversation({ key, monitor, traces, startedAt, callerOf });
      } else if (traces.length > 0) {
        const outcome = await this.runPass({ key, monitor, traces, startedAt, callerOf });
        logger.debug({ ...key, traces: traces.length, ...outcome }, "Micro-batch pass done");
      }
      if (due.length < MICROBATCH_PASS_SIZE) return;
    }
  }

  private async runPass(input: PassInput): Promise<PassOutcome> {
    const { key, monitor, traces, startedAt } = input;
    let page: LangWatchQLTextPage | undefined;
    let failure: unknown;
    try {
      page = await this.readPage({
        sql: monitor.query,
        traces,
        window: microbatchWindowOf(traces.map((trace) => trace.entry)),
        callerOf: input.callerOf,
      });
    } catch (error) {
      if (error instanceof MicrobatchRunHaltedError) throw error;
      failure = error;
    }
    if (!page?.isComplete) {
      const split = microbatchPassSplit({
        traces: traces.length,
        ...(page ? {} : { error: failure }),
      });
      if (split.kind === "split") return this.runSplit({ ...input, size: split.size });
      logger.warn(
        {
          ...key,
          traces: traces.length,
          error: failure instanceof Error ? failure.message : failure,
        },
        "An online evaluation's micro-batch pass failed; its traces count one tick",
      );
      const settled = await this.settleUnmatched({ ...input, projected: new Set() });
      return { ...settled, matched: 0, unsent: 0 };
    }
    const byTrace = matchedRowsByTrace(page.rows);
    const matches = traces.flatMap((trace) => {
      const row = byTrace.get(trace.entry.data.traceId);
      if (!row) return [];
      const microbatch = {
        ...matchedVariablesOf({ row, plan: monitor.matchPlan }),
        evaluator: monitor.evaluator,
        parameters: monitor.parameters,
      };
      return [{ trace, data: { ...trace.entry.data, microbatch } }];
    });
    const { sent, unsent } = await this.send({ key, startedAt, matches });
    const unmatched = traces.filter((trace) => !byTrace.has(trace.entry.data.traceId));
    const projected = await this.projectedOf({ key, unmatched });
    const settled = await this.settleUnmatched({
      key,
      traces: unmatched,
      projected,
      monitor,
      startedAt,
    });
    return { ...settled, matched: sent, unsent };
  }

  /**
   * A conversation-level monitor's due entries: arrivals the end check returns become ends in
   * the same tick, and every end is checked with one page pass of the stored statement over its
   * end trace and conversation. ADR-260.
   */
  private async runConversation(input: PassInput): Promise<void> {
    const isEnd = (trace: QueuedTrace) => trace.entry.data.conversation?.stage === "ended";
    const ended = await this.checkArrivals({
      ...input,
      traces: input.traces.filter((trace) => !isEnd(trace)),
    });
    await this.checkEnds({ ...input, traces: [...input.traces.filter(isEnd), ...ended] });
  }

  /** The arrivals that ended their conversation, as ends; the rest leave or wait. */
  private async checkArrivals(input: PassInput): Promise<QueuedTrace[]> {
    const { key, monitor, traces, startedAt, callerOf } = input;
    if (traces.length === 0) return [];
    const end = monitor.conversation?.end;
    if (!end?.endsOnArrival) {
      await this.deps.queue.remove({ ...key, slots: traces.map((trace) => trace.slot) });
      return [];
    }
    const { rows, failed } = await this.readRows({
      key,
      traces,
      read: (chunk) =>
        this.readPage({
          sql: end.statement,
          traces: chunk,
          window: microbatchWindowOf(chunk.map((trace) => trace.entry)),
          callerOf,
        }),
    });
    const byTrace = matchedRowsByTrace(rows);
    const failedSlots = new Set(failed.map((trace) => trace.slot));
    const unmatched = traces.filter(
      (trace) => !byTrace.has(trace.entry.data.traceId) && !failedSlots.has(trace.slot),
    );
    const projected = await this.projectedOf({ key, unmatched });
    await this.settleUnmatched({
      key,
      traces: [...unmatched, ...failed],
      projected,
      monitor,
      startedAt,
    });
    return traces
      .filter((trace) => byTrace.has(trace.entry.data.traceId))
      .map((trace) => ({
        ...trace,
        entry: { data: asConversationEnd(trace.entry.data), ticks: 0 },
      }));
  }

  /**
   * Each end judged when its row comes back: only while the end trace is still its conversation's
   * latest. An end with no row is checked again, up to the last tick, then leaves.
   */
  private async checkEnds(input: PassInput): Promise<void> {
    const { key, monitor, traces, startedAt, callerOf } = input;
    if (traces.length === 0) return;
    const { rows } = await this.readRows({
      key,
      traces,
      read: (chunk) =>
        this.readPage({
          sql: monitor.query,
          traces: chunk,
          conversationIds: [...new Set(chunk.flatMap((trace) => trace.entry.data.threadId ?? []))],
          window: conversationWindowOf(chunk.map((trace) => trace.entry)),
          callerOf,
        }),
    });
    const byTrace = matchedRowsByTrace(rows);
    const matches = traces.flatMap((trace) => {
      const row = byTrace.get(trace.entry.data.traceId);
      if (!row) return [];
      const microbatch = {
        ...matchedVariablesOf({ row, plan: monitor.matchPlan }),
        evaluator: monitor.evaluator,
        parameters: monitor.parameters,
      };
      return [{ trace, data: { ...trace.entry.data, microbatch } }];
    });
    await this.send({ key, startedAt, matches });
    await this.settleUnmatched({
      key,
      traces: traces.filter((trace) => !byTrace.has(trace.entry.data.traceId)),
      projected: new Set(),
      monitor,
      startedAt,
    });
  }

  /**
   * The rows of a read over the traces, read again in smaller passes when refused or cut; the
   * traces no pass could read come back as failed.
   */
  private async readRows({
    key,
    traces,
    read,
  }: {
    key: MicrobatchMonitorKey;
    traces: readonly QueuedTrace[];
    read: (traces: readonly QueuedTrace[]) => Promise<LangWatchQLTextPage>;
  }): Promise<{ rows: Readonly<Record<string, unknown>>[]; failed: QueuedTrace[] }> {
    let page: LangWatchQLTextPage | undefined;
    let failure: unknown;
    try {
      page = await read(traces);
    } catch (error) {
      if (error instanceof MicrobatchRunHaltedError) throw error;
      failure = error;
    }
    if (page?.isComplete) return { rows: [...page.rows], failed: [] };
    const split = microbatchPassSplit({
      traces: traces.length,
      ...(page ? {} : { error: failure }),
    });
    if (split.kind === "none") {
      logger.warn(
        {
          ...key,
          traces: traces.length,
          error: failure instanceof Error ? failure.message : failure,
        },
        "A conversation micro-batch pass failed; its entries count one tick",
      );
      return { rows: [], failed: [...traces] };
    }
    const rows: Readonly<Record<string, unknown>>[] = [];
    const failed: QueuedTrace[] = [];
    for (let start = 0; start < traces.length; start += split.size) {
      const part = await this.readRows({
        key,
        traces: traces.slice(start, start + split.size),
        read,
      });
      rows.push(...part.rows);
      failed.push(...part.failed);
    }
    return { rows, failed };
  }

  /** A refused or cut page read again as smaller passes, one after another. */
  private async runSplit(input: PassInput & { size: number }): Promise<PassOutcome> {
    const total = { matched: 0, left: 0, retried: 0, expired: 0, unsent: 0 };
    for (let start = 0; start < input.traces.length; start += input.size) {
      const outcome = await this.runPass({
        ...input,
        traces: input.traces.slice(start, start + input.size),
      });
      for (const field of Object.keys(total) as (keyof PassOutcome)[])
        total[field] += outcome[field];
    }
    return total;
  }

  /**
   * Sends each matched command. A failed send stays queued holding the command it was, so the
   * next tick sends it again without matching it again and without counting a tick.
   */
  private async send({
    key,
    startedAt,
    matches,
  }: {
    key: MicrobatchMonitorKey;
    startedAt: number;
    matches: readonly Readonly<{ trace: QueuedTrace; data: ExecuteEvaluationCommandData }>[];
  }): Promise<{ sent: number; unsent: number }> {
    const sent: string[] = [];
    const unsent: QueuedTrace[] = [];
    for (const { trace, data } of matches) {
      try {
        await this.deps.dispatch(data);
        sent.push(trace.slot);
      } catch (error) {
        logger.warn(
          {
            ...key,
            traceId: trace.entry.data.traceId,
            error: error instanceof Error ? error.message : error,
          },
          "A micro-batch match could not be sent; it is sent again on the next tick",
        );
        unsent.push({ ...trace, entry: { ...trace.entry, data } });
      }
    }
    await this.deps.queue.remove({ ...key, slots: sent });
    await this.deps.queue.retry({
      ...key,
      traces: unsent,
      dueAt: startedAt + MICROBATCH_TICK_MS / 2,
    });
    return { sent: sent.length, unsent: unsent.length };
  }

  /** The page pass of a statement over the traces as the project, hydrated with its calls. */
  private async readPage({
    sql,
    traces,
    conversationIds,
    window,
    callerOf,
  }: {
    sql: string;
    traces: readonly QueuedTrace[];
    conversationIds?: readonly string[];
    window: { fromMs: number };
    callerOf: () => Promise<LangWatchQLRunCaller>;
  }): Promise<LangWatchQLTextPage> {
    let caller: LangWatchQLRunCaller;
    try {
      caller = await callerOf();
      await this.deps.analytics.assertLangWatchQLWithinBounds({ projectId: caller.project.id });
    } catch (error) {
      throw new MicrobatchRunHaltedError(error);
    }
    const { project, protections } = caller;
    const calls = this.deps.analytics.validateLangWatchQL({
      projectId: project.id,
      protections,
      sql,
      isInstantEvalsEnabled: false,
    }).appFunctions;
    return this.deps.analytics.hydrateLangWatchQLTextPage({
      project,
      protections,
      sql,
      calls,
      traceIds: traces.map((trace) => trace.entry.data.traceId),
      ...(conversationIds ? { conversationIds } : {}),
      window,
      isInstantEvalsEnabled: false,
    });
  }

  /** Which unmatched traces are in trace_summaries; none when the read fails. */
  private async projectedOf({
    key,
    unmatched,
  }: {
    key: MicrobatchMonitorKey;
    unmatched: readonly QueuedTrace[];
  }): Promise<ReadonlySet<string>> {
    if (unmatched.length === 0) return new Set();
    try {
      const existing = await this.deps.traces.findExistingTraceIds({
        projectId: key.projectId,
        traceIds: unmatched.map((trace) => trace.entry.data.traceId),
      });
      return new Set(existing);
    } catch (error) {
      logger.warn(
        { ...key, error: error instanceof Error ? error.message : error },
        "Could not read which micro-batch traces are projected; they count one tick",
      );
      return new Set();
    }
  }

  /** Lets go of unmatched traces, keeps the not yet projected, expires them after the last tick. */
  private async settleUnmatched({
    key,
    traces,
    projected,
    monitor,
    startedAt,
  }: {
    key: MicrobatchMonitorKey;
    traces: readonly QueuedTrace[];
    projected: ReadonlySet<string>;
    monitor: MicrobatchMonitor;
    startedAt: number;
  }): Promise<Omit<PassOutcome, "matched" | "unsent">> {
    const readsOtherEvaluation = monitor.matchPlan.dependsOn.length > 0;
    const leaving: string[] = [];
    const expired: string[] = [];
    const retried: QueuedTrace[] = [];
    for (const trace of traces) {
      const fate = unmatchedFate({
        isProjected: projected.has(trace.entry.data.traceId),
        readsOtherEvaluation,
        ticks: trace.entry.ticks,
      });
      if (fate === "leave") leaving.push(trace.slot);
      else if (fate === "expire") expired.push(trace.slot);
      else retried.push({ ...trace, entry: { ...trace.entry, ticks: trace.entry.ticks + 1 } });
    }
    if (expired.length > 0) {
      logger.info(
        { ...key, traces: expired.length },
        "Micro-batch traces left the queue unjudged after their last tick",
      );
    }
    await this.deps.queue.remove({ ...key, slots: [...leaving, ...expired] });
    // Due again half a tick on, so this run's later passes skip them and the next tick reads them.
    await this.deps.queue.retry({
      ...key,
      traces: retried,
      dueAt: startedAt + MICROBATCH_TICK_MS / 2,
    });
    return { left: leaving.length, retried: retried.length, expired: expired.length };
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}
