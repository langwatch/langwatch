import type { LangWatchQLRunCaller, LangWatchQLTextPage } from "@langwatch/analytics-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { MonitorMatchPlan, MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";

import type {
  EvaluationMicrobatchQueueRepository,
  MicrobatchMonitorKey,
} from "../../../repositories/evaluation-microbatch-queue.repository.ts";
import {
  asConversationEnd,
  type ConversationEndCheck,
  conversationWindowOf,
  isQuietEnd,
} from "../../../rules/evaluation-conversation.rules.ts";
import {
  MICROBATCH_MAX_QUEUED,
  matchedRowsByTrace,
  matchedVariablesOf,
  microbatchPassSplit,
  microbatchWindowOf,
  type MicrobatchMatchedEvaluator,
  type MicrobatchQueuedTrace,
} from "../../../rules/evaluation-microbatch.rules.ts";

const logger = createLogger("langwatch:evaluation:microbatch-conversation-run");

export type QueuedTrace = Readonly<{ slot: string; entry: MicrobatchQueuedTrace }>;

/** A monitor the run checks: its statement and plan, and the evaluator version and settings. */
export type MicrobatchMonitor = Readonly<{
  id: string;
  query: string;
  matchPlan: MonitorMatchPlan;
  evaluator: MicrobatchMatchedEvaluator | null;
  parameters: MonitorWithEvaluator["parameters"];
  /** At conversation level, how an arriving trace ends its conversation. */
  conversation?: Readonly<{ end: ConversationEndCheck }>;
}>;

/**
 * A pass that could not ask at all: the project is past its per-minute LangWatchQL limit or its
 * caller could not be resolved. The run stops; its traces stay due and count no tick.
 */
export class MicrobatchRunHaltedError extends Error {
  constructor(readonly reason: unknown) {
    super(reason instanceof Error ? reason.message : String(reason));
    this.name = "MicrobatchRunHaltedError";
  }
}

export type PassInput = Readonly<{
  key: MicrobatchMonitorKey;
  monitor: MicrobatchMonitor;
  traces: readonly QueuedTrace[];
  startedAt: number;
  callerOf: () => Promise<LangWatchQLRunCaller>;
}>;

/** The run's own reads and writes, which a conversation pass shares with a trace pass. */
type EvaluationMicrobatchConversationRunDeps = Readonly<{
  queue: Pick<EvaluationMicrobatchQueueRepository, "remove" | "takeDue">;
  readPage: (input: {
    sql: string;
    traces: readonly QueuedTrace[];
    conversationIds?: readonly string[];
    window: { fromMs: number };
    callerOf: () => Promise<LangWatchQLRunCaller>;
  }) => Promise<LangWatchQLTextPage>;
  projectedOf: (input: {
    key: MicrobatchMonitorKey;
    unmatched: readonly QueuedTrace[];
  }) => Promise<ReadonlySet<string>>;
  settleUnmatched: (input: {
    key: MicrobatchMonitorKey;
    traces: readonly QueuedTrace[];
    projected: ReadonlySet<string>;
    monitor: MicrobatchMonitor;
    startedAt: number;
  }) => Promise<unknown>;
  send: (input: {
    key: MicrobatchMonitorKey;
    startedAt: number;
    matches: readonly Readonly<{ trace: QueuedTrace; data: ExecuteEvaluationCommandData }>[];
  }) => Promise<unknown>;
}>;

/**
 * A conversation-level monitor's micro-batch pass: arrivals checked against the end rule, ends
 * read with the stored statement over their conversation. ADR-260.
 */
export class EvaluationMicrobatchConversationRunService {
  static create(
    deps: EvaluationMicrobatchConversationRunDeps,
  ): EvaluationMicrobatchConversationRunService {
    return new EvaluationMicrobatchConversationRunService(deps);
  }

  private constructor(private readonly deps: EvaluationMicrobatchConversationRunDeps) {}

  /**
   * Sends each queued quiet end of a monitor that no longer runs on the micro-batch back as a
   * conversation end, which the run judges on the thread path its command left (ADR-271).
   */
  async handBackQuietEnds({
    key,
    startedAt,
  }: {
    key: MicrobatchMonitorKey;
    startedAt: number;
  }): Promise<void> {
    const queued = await this.deps.queue.takeDue({
      ...key,
      now: Number.MAX_SAFE_INTEGER,
      limit: MICROBATCH_MAX_QUEUED,
    });
    const ends = queued.filter(
      (trace): trace is QueuedTrace =>
        trace.entry?.data.conversation?.stage === "ended" && isQuietEnd(trace.entry.data),
    );
    if (ends.length === 0) return;
    await this.deps.send({
      key,
      startedAt,
      matches: ends.map((trace) => ({
        trace,
        data: {
          ...trace.entry.data,
          microbatch: trace.entry.data.microbatch ?? { variables: null },
        },
      })),
    });
  }

  /**
   * A conversation-level monitor's due entries: arrivals the end check returns become ends in
   * the same tick, and every end is checked with one page pass of the stored statement over its
   * end trace and conversation. ADR-260.
   */
  async run(input: PassInput): Promise<void> {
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
        this.deps.readPage({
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
    const projected = await this.deps.projectedOf({ key, unmatched });
    await this.deps.settleUnmatched({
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
        this.deps.readPage({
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
    await this.deps.send({ key, startedAt, matches });
    await this.deps.settleUnmatched({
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
}
