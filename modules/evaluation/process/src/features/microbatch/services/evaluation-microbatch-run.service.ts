import type {
  AnalyticsApi,
  LangWatchQLRunCaller,
  LangWatchQLTextPage,
} from "@langwatch/analytics-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import {
  MONITOR_MOVED_CONVERSATION_QUERY,
  readsConversationsView,
  runsAtConversationLevel,
  type MonitorApi,
} from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import type {
  EvaluationMicrobatchQueueRepository,
  MicrobatchMonitorKey,
} from "../../../repositories/evaluation-microbatch-queue.repository.ts";
import {
  conversationEndCheckOf,
  endsWhenQuiet,
} from "../../../rules/evaluation-conversation.rules.ts";
import {
  MICROBATCH_PASS_SIZE,
  MICROBATCH_PASSES_PER_RUN,
  matchedRowsByTrace,
  matchedVariablesOf,
  microbatchPassSplit,
  microbatchRetryAt,
  microbatchWindowOf,
  nextEntryOf,
  runsOnMicrobatch,
  unmatchedFate,
} from "../../../rules/evaluation-microbatch.rules.ts";
import type { EvaluationLifecycleService } from "../../../services/evaluation-lifecycle.service.ts";
import {
  EvaluationMicrobatchConversationRunService,
  MicrobatchRunHaltedError,
  type MicrobatchMonitor,
  type PassInput,
  type QueuedTrace,
} from "./evaluation-microbatch-conversation-run.service.ts";
import type { EvaluationMicrobatchFlagService } from "./evaluation-microbatch-flag.service.ts";
import { EvaluationMicrobatchRefusalService } from "./evaluation-microbatch-refusal.service.ts";
import { EvaluationMicrobatchUpstreamService } from "./evaluation-microbatch-upstream.service.ts";

const logger = createLogger("langwatch:evaluation:microbatch-run");

type EvaluationMicrobatchRunDeps = Readonly<{
  queue: EvaluationMicrobatchQueueRepository;
  flag: Pick<EvaluationMicrobatchFlagService, "isOnStrictly">;
  monitors: Pick<MonitorApi, "findById">;
  projects: Pick<ProjectApi, "findOrganizationId">;
  /** Asked as the project's run fires, so a suspended organization's checks stop (ADR-209). */
  authz: Pick<AuthzApi, "getStanding">;
  analytics: Pick<
    AnalyticsApi,
    | "resolveApiKeyRunCaller"
    | "resolveSavedBackgroundQueryProtections"
    | "resolveSystemStatementProtections"
    | "assertLangWatchQLWithinBounds"
    | "validateLangWatchQL"
    | "hydrateLangWatchQLTextPage"
  >;
  traces: Pick<TraceApi, "findExistingTraceIds">;
  /** Told of a query the privacy settings refuse two ticks in a row, which pauses the monitor. */
  lifecycle: Pick<EvaluationLifecycleService, "monitorQueryRefused">;
  /** Sends executeEvaluation for a matched trace, under the micro-batch's job id. */
  dispatch: (data: ExecuteEvaluationCommandData) => Promise<void>;
  now?: () => number;
}>;

/** What one pass did with its traces. */
type PassOutcome = Readonly<{
  matched: number;
  left: number;
  retried: number;
  expired: number;
  /** Matched but not sent; kept for the next tick without counting one. */
  unsent: number;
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

  private readonly conversations: EvaluationMicrobatchConversationRunService;
  private readonly upstream: EvaluationMicrobatchUpstreamService;
  private readonly refusals: EvaluationMicrobatchRefusalService;

  private constructor(private readonly deps: EvaluationMicrobatchRunDeps) {
    this.refusals = EvaluationMicrobatchRefusalService.create({
      queue: deps.queue,
      lifecycle: deps.lifecycle,
    });
    this.conversations = EvaluationMicrobatchConversationRunService.create({
      queue: deps.queue,
      readPage: (input) => this.readPage(input),
      projectedOf: (input) => this.projectedOf(input),
      settleUnmatched: (input) => this.settleUnmatched(input),
      refusals: this.refusals,
      send: (input) => this.send(input),
    });
    this.upstream = EvaluationMicrobatchUpstreamService.create({ analytics: deps.analytics });
  }

  /** The projects holding queued traces, for the tick to send one run each. */
  listQueuedProjects({ limit }: { limit: number }): Promise<string[]> {
    return this.deps.queue.findProjects({ limit });
  }

  /** `tickAt` is the tick the run is for; a run sent by no clock is its own tick. */
  async runProject({ projectId, tickAt }: { projectId: string; tickAt?: number }): Promise<void> {
    const startedAt = this.now();
    const monitorIds = await this.deps.queue.findMonitors({ projectId });
    // Off and unreadable look alike from a cached flag store, so neither clears the queues: they
    // expire with the queue TTL, and the project leaves the list once they have. A suspended
    // organization's queues wait the same way, so a lift within their TTL runs them.
    if (monitorIds.length === 0 || !(await this.projectRuns(projectId))) {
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
        await this.drainMonitor({ key, monitor, startedAt, tickAt: tickAt ?? startedAt, callerOf });
        await this.deps.queue.settleMonitor(key);
      } catch (error) {
        if (error instanceof MicrobatchRunHaltedError) {
          logger.warn(
            { projectId, monitorId, error },
            "The project's micro-batch run stopped before it could read; its traces stay due",
          );
          break;
        }
        logger.error(
          { projectId, monitorId, error },
          "An online evaluation's micro-batch run failed; its traces stay queued",
        );
      }
    }
    await this.deps.queue.settleProject({ projectId, now: this.now() });
  }

  /**
   * Whether the flag is on and the project's organization, looked up once, stands. One that cannot
   * be read answers no: the traces wait for the next tick, never cleared.
   */
  private async projectRuns(projectId: string): Promise<boolean> {
    try {
      const organizationId = await this.deps.projects.findOrganizationId(projectId);
      if (!organizationId) return false;
      if (!(await this.deps.flag.isOnStrictly(projectId, async () => organizationId))) return false;
      const standing = await this.deps.authz.getStanding({ organizationId, userId: null });
      return standing.organization;
    } catch (error) {
      logger.warn(
        { projectId, error },
        "Could not read whether the project runs the micro-batch; its traces stay queued",
      );
      return false;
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
      revision: monitor.updatedAt.getTime(),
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
              endsWhenQuiet: endsWhenQuiet(monitor.endRule),
            },
          }
        : {}),
    };
  }

  private async callerOf(projectId: string): Promise<LangWatchQLRunCaller> {
    const [project, protections] = await Promise.all([
      this.deps.analytics.resolveApiKeyRunCaller({ projectId }),
      this.deps.analytics.resolveSavedBackgroundQueryProtections({ projectId }),
    ]);
    return { project, protections };
  }

  /** Up to a few passes of the oldest due traces; a pass short of the size ends the run. */
  private async drainMonitor({
    key,
    monitor,
    startedAt,
    tickAt,
    callerOf,
  }: {
    key: MicrobatchMonitorKey;
    monitor: MicrobatchMonitor;
    startedAt: number;
    tickAt: number;
    callerOf: () => Promise<LangWatchQLRunCaller>;
  }): Promise<void> {
    const retryAt = microbatchRetryAt({ tickAt, startedAt });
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
        retryAt,
        matches: carried.map((trace) => ({ trace, data: trace.entry.data })),
      });
      const traces = read.filter((queued) => queued.entry.data.microbatch === undefined);
      if (traces.length > 0 && monitor.conversation) {
        await this.conversations.run({ key, monitor, traces, retryAt, tickAt, callerOf });
      } else if (traces.length > 0) {
        const outcome = await this.runPass({ key, monitor, traces, retryAt, tickAt, callerOf });
        logger.debug({ ...key, traces: traces.length, ...outcome }, "Micro-batch pass done");
      }
      if (due.length < MICROBATCH_PASS_SIZE) return;
    }
  }

  private async runPass(input: PassInput): Promise<PassOutcome> {
    const { key, monitor, traces, retryAt } = input;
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
      await this.refusals.failed({ ...input, statement: "query", failure });
      logger.warn(
        {
          ...key,
          traces: traces.length,
          error: failure,
        },
        "An online evaluation's micro-batch pass failed; its traces count one tick",
      );
      const settled = await this.settleUnmatched({ ...input, projected: new Set() });
      return { ...settled, matched: 0, unsent: 0 };
    }
    await this.refusals.accepted({ key, monitor, statement: "query" });
    const byTrace = matchedRowsByTrace(page.rows);
    // A dependent run is judged only once the result it follows is readable, never on another one.
    const upstreamPending = await this.upstream.pendingOf({ ...input, candidates: traces });
    const isReady = (trace: QueuedTrace) =>
      byTrace.has(trace.entry.data.traceId) && !upstreamPending.has(trace.slot);
    const matches = traces.flatMap((trace) => {
      const row = byTrace.get(trace.entry.data.traceId);
      if (!row || !isReady(trace)) return [];
      const microbatch = {
        ...matchedVariablesOf({ row, plan: monitor.matchPlan }),
        evaluator: monitor.evaluator,
        parameters: monitor.parameters,
      };
      return [{ trace, data: { ...trace.entry.data, microbatch } }];
    });
    const { sent, unsent } = await this.send({ key, retryAt, matches });
    const unmatched = traces.filter((trace) => !isReady(trace));
    const projected = await this.projectedOf({ key, unmatched });
    const settled = await this.settleUnmatched({
      key,
      traces: unmatched,
      projected,
      upstreamPending,
      monitor,
      retryAt,
    });
    return { ...settled, matched: sent, unsent };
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
    retryAt,
    matches,
  }: {
    key: MicrobatchMonitorKey;
    retryAt: number;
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
            error,
          },
          "A micro-batch match could not be sent; it is sent again on the next tick",
        );
        unsent.push({ ...trace, entry: { ...trace.entry, data } });
      }
    }
    await this.deps.queue.remove({ ...key, slots: sent });
    await this.deps.queue.retry({ ...key, traces: unsent, dueAt: retryAt });
    return { sent: sent.length, unsent: unsent.length };
  }

  /**
   * The page pass of a statement over the traces as the project, hydrated with its calls. The one
   * the move wrote names only ids, so it is read as the system and no privacy rule stops it.
   */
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
    const { project } = caller;
    const protections = await this.protectionsOf({ sql, caller });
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

  /** The run's own protections, or the system's for the exact statement the move writes. */
  private async protectionsOf(input: { sql: string; caller: LangWatchQLRunCaller }) {
    const { sql, caller } = input;
    if (sql !== MONITOR_MOVED_CONVERSATION_QUERY) return caller.protections;
    try {
      return await this.deps.analytics.resolveSystemStatementProtections({
        projectId: caller.project.id,
      });
    } catch (error) {
      throw new MicrobatchRunHaltedError(error);
    }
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
        { ...key, error },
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
    upstreamPending = new Set(),
    monitor,
    retryAt,
  }: {
    key: MicrobatchMonitorKey;
    traces: readonly QueuedTrace[];
    projected: ReadonlySet<string>;
    upstreamPending?: ReadonlySet<string>;
    monitor: MicrobatchMonitor;
    retryAt: number;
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
        upstreamPending: upstreamPending.has(trace.slot),
        waits: trace.entry.waits ?? 0,
      });
      if (fate === "leave") leaving.push(trace.slot);
      else if (fate === "expire") expired.push(trace.slot);
      else retried.push({ ...trace, entry: nextEntryOf({ entry: trace.entry, fate }) });
    }
    if (expired.length > 0) {
      logger.info(
        { ...key, traces: expired.length },
        "Micro-batch traces left the queue unjudged after their last tick",
      );
    }
    await this.deps.queue.remove({ ...key, slots: [...leaving, ...expired] });
    await this.deps.queue.retry({ ...key, traces: retried, dueAt: retryAt });
    return { left: leaving.length, retried: retried.length, expired: expired.length };
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}
