import type { AnalyticsApi, LangWatchQLRunCaller } from "@langwatch/analytics-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { MonitorApi, MonitorMatchPlan } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { TraceApi } from "@langwatch/trace-contract";

import type {
  EvaluationMicrobatchQueueRepository,
  MicrobatchMonitorKey,
} from "../../../repositories/evaluation-microbatch-queue.repository.ts";
import {
  MICROBATCH_PASS_SIZE,
  MICROBATCH_PASSES_PER_RUN,
  MICROBATCH_TICK_MS,
  matchedRowsByTrace,
  matchedVariablesOf,
  microbatchWindowOf,
  runsOnMicrobatch,
  unmatchedFate,
  type MicrobatchQueuedTrace,
} from "../../../rules/evaluation-microbatch.rules.ts";
import type { EvaluationMicrobatchFlagService } from "./evaluation-microbatch-flag.service.ts";

const logger = createLogger("langwatch:evaluation:microbatch-run");

type QueuedTrace = Readonly<{ traceId: string; entry: MicrobatchQueuedTrace }>;

/** A monitor the run checks: its statement and the plan derived from it. */
type MicrobatchMonitor = Readonly<{ id: string; query: string; matchPlan: MonitorMatchPlan }>;

type EvaluationMicrobatchRunDeps = Readonly<{
  queue: EvaluationMicrobatchQueueRepository;
  flag: Pick<EvaluationMicrobatchFlagService, "isOn">;
  monitors: Pick<MonitorApi, "findById">;
  analytics: Pick<
    AnalyticsApi,
    | "resolveApiKeyRunCaller"
    | "resolveProjectProtections"
    | "assertLangWatchQLWithinBounds"
    | "validateLangWatchQL"
    | "hydrateLangWatchQLTexts"
  >;
  traces: Pick<TraceApi, "findExistingTraceIds">;
  /** Sends executeEvaluation for a matched trace, under the micro-batch's job id. */
  dispatch: (data: ExecuteEvaluationCommandData) => Promise<void>;
  now?: () => number;
}>;

/** What one pass did with its traces. */
type PassOutcome = Readonly<{ matched: number; left: number; retried: number; expired: number }>;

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
    const isOn = monitorIds.length > 0 && (await this.deps.flag.isOn(projectId));
    let caller: Promise<LangWatchQLRunCaller> | undefined;
    const callerOf = () => (caller ??= this.callerOf(projectId));
    for (const monitorId of monitorIds) {
      const key = { projectId, monitorId };
      try {
        const monitor = isOn ? await this.runnableMonitor(key) : undefined;
        if (!monitor) {
          await this.deps.queue.clearMonitor(key);
          continue;
        }
        await this.drainMonitor({ key, monitor, startedAt, callerOf });
        await this.deps.queue.settleMonitor(key);
      } catch (error) {
        logger.error(
          { projectId, monitorId, error: error instanceof Error ? error.message : String(error) },
          "An online evaluation's micro-batch run failed; its traces stay queued",
        );
      }
    }
    await this.deps.queue.settleProject({ projectId, runStartedAt: startedAt });
  }

  /** The monitor, when it still runs on the micro-batch: on, per message, a micro-batch plan. */
  private async runnableMonitor({
    projectId,
    monitorId,
  }: MicrobatchMonitorKey): Promise<MicrobatchMonitor | undefined> {
    const monitor = await this.deps.monitors.findById({ projectId, id: monitorId });
    if (!monitor?.enabled || monitor.executionMode !== "ON_MESSAGE") return undefined;
    if (!runsOnMicrobatch(monitor)) return undefined;
    return { id: monitor.id, query: monitor.query, matchPlan: monitor.matchPlan };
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
      const unreadable = due.filter((queued) => !queued.entry).map((queued) => queued.traceId);
      await this.deps.queue.remove({ ...key, traceIds: unreadable });
      const traces = due.filter((queued): queued is QueuedTrace => queued.entry !== undefined);
      if (traces.length > 0) {
        const outcome = await this.runPass({ key, monitor, traces, startedAt, callerOf });
        logger.debug({ ...key, traces: traces.length, ...outcome }, "Micro-batch pass done");
      }
      if (due.length < MICROBATCH_PASS_SIZE) return;
    }
  }

  private async runPass({
    key,
    monitor,
    traces,
    startedAt,
    callerOf,
  }: {
    key: MicrobatchMonitorKey;
    monitor: MicrobatchMonitor;
    traces: readonly QueuedTrace[];
    startedAt: number;
    callerOf: () => Promise<LangWatchQLRunCaller>;
  }): Promise<PassOutcome> {
    let rows: readonly Record<string, unknown>[];
    try {
      rows = await this.readPage({ monitor, traces, callerOf });
    } catch (error) {
      logger.warn(
        { ...key, traces: traces.length, error: error instanceof Error ? error.message : error },
        "An online evaluation's micro-batch pass failed; its traces count one tick",
      );
      const settled = await this.settleUnmatched({
        key,
        traces,
        projected: new Set(),
        monitor,
        startedAt,
      });
      return { ...settled, matched: 0 };
    }
    const byTrace = matchedRowsByTrace(rows);
    const unsent: QueuedTrace[] = [];
    const sent: string[] = [];
    for (const trace of traces) {
      const row = byTrace.get(trace.traceId);
      if (!row) continue;
      try {
        await this.deps.dispatch({
          ...trace.entry.data,
          microbatch: matchedVariablesOf({ row, plan: monitor.matchPlan }),
        });
        sent.push(trace.traceId);
      } catch (error) {
        logger.warn(
          { ...key, traceId: trace.traceId, error: error instanceof Error ? error.message : error },
          "A micro-batch match could not be sent; it is checked again on the next tick",
        );
        unsent.push(trace);
      }
    }
    await this.deps.queue.remove({ ...key, traceIds: sent });
    const unmatched = traces.filter((trace) => !byTrace.has(trace.traceId));
    const projected = await this.projectedOf({ key, unmatched });
    const settled = await this.settleUnmatched({
      key,
      traces: [...unmatched, ...unsent],
      projected,
      monitor,
      startedAt,
    });
    return { ...settled, matched: sent.length };
  }

  /** The page pass over the traces as the project, hydrated with the statement's calls. */
  private async readPage({
    monitor,
    traces,
    callerOf,
  }: {
    monitor: MicrobatchMonitor;
    traces: readonly QueuedTrace[];
    callerOf: () => Promise<LangWatchQLRunCaller>;
  }): Promise<readonly Record<string, unknown>[]> {
    const { project, protections } = await callerOf();
    await this.deps.analytics.assertLangWatchQLWithinBounds({ projectId: project.id });
    const calls = this.deps.analytics.validateLangWatchQL({
      projectId: project.id,
      protections,
      sql: monitor.query,
      isInstantEvalsEnabled: false,
    }).appFunctions;
    return this.deps.analytics.hydrateLangWatchQLTexts({
      project,
      protections,
      sql: monitor.query,
      calls,
      traceIds: traces.map((trace) => trace.traceId),
      window: microbatchWindowOf(traces.map((trace) => trace.entry)),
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
        traceIds: unmatched.map((trace) => trace.traceId),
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
  }): Promise<Omit<PassOutcome, "matched">> {
    const readsOtherEvaluation = monitor.matchPlan.dependsOn.length > 0;
    const leaving: string[] = [];
    const expired: string[] = [];
    const retried: QueuedTrace[] = [];
    for (const trace of traces) {
      const fate = unmatchedFate({
        isProjected: projected.has(trace.traceId),
        readsOtherEvaluation,
        ticks: trace.entry.ticks,
      });
      if (fate === "leave") leaving.push(trace.traceId);
      else if (fate === "expire") expired.push(trace.traceId);
      else retried.push({ ...trace, entry: { ...trace.entry, ticks: trace.entry.ticks + 1 } });
    }
    if (expired.length > 0) {
      logger.info(
        { ...key, traces: expired.length },
        "Micro-batch traces left the queue unjudged after their last tick",
      );
    }
    await this.deps.queue.remove({ ...key, traceIds: [...leaving, ...expired] });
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
