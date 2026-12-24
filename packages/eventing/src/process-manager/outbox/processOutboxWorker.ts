import type { Logger } from "@langwatch/observability";

import { incrementEsProcessOutboxStuckDrains } from "../../metrics.ts";
import type { DispatchReport, OutboxDispatcherService } from "./outboxDispatcherService.ts";

const DEFAULT_INTERVAL_MS = 1_000;
/** Ceiling for the idle backoff; a notify() resets the poll to `intervalMs`. */
const DEFAULT_MAX_IDLE_INTERVAL_MS = 30_000;
const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_STUCK_DRAIN_TIMEOUT_MS = 300_000;
/**
 * How many abandoned drains may still be pending before the worker stops
 * starting new ones. `runOnce` has no abort path, so a hung delivery keeps
 * its batch alive for the pod's life, and starting more only piles up more.
 */
const MAX_ABANDONED_DRAINS = 5;

/** A drain that leased nothing. */
function leasedNothing(report: DispatchReport): boolean {
  const { dispatched, retried, dead, released, fenced } = report;
  return [dispatched, retried, dead, released, fenced].every((keys) => keys.length === 0);
}

/** A drain that leased a full batch likely left a backlog: drain again at once. */
function leasedFullBatch(report: DispatchReport | undefined, batchSize: number): boolean {
  if (!report) return false;
  const { dispatched, retried, dead, released, fenced } = report;
  const leased = [dispatched, retried, dead, released, fenced].reduce(
    (total, keys) => total + keys.length,
    0,
  );
  return leased >= batchSize;
}

/** What one drain settled with; its own, so an abandoned one settling late changes no other. */
interface DrainOutcome {
  report: DispatchReport | undefined;
  /** What it was allowed to lease: a drain that leased it all drains again at once. */
  leaseLimit: number;
  /** The gate had no room, for the drain or for a message in it; a lease-budget release is null. */
  held: "drain" | "message" | null;
}

/** One drain's watchdog timer, replaced each time a still-progressing drain re-arms it. */
interface DrainWatchdog {
  timer: NodeJS.Timeout | null;
}

function clampFraction(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(Math.max(value, 0), 1);
}

export interface ProcessOutboxWorkerOptions {
  /** With `lastProgressAt`, a drain still renewing its lease never counts as stuck. */
  dispatcher: Pick<OutboxDispatcherService, "runOnce"> &
    Partial<Pick<OutboxDispatcherService, "lastProgressAt">>;
  logger: Logger;
  /** Process-manager name, used to label stuck-drain metrics and logs. */
  name?: string;
  intervalMs?: number;
  /** Each poll that leases nothing or fails doubles the interval up to this ceiling. */
  maxIdleIntervalMs?: number;
  batchSize?: number;
  /** Stuck drain timeout; generous to avoid false positives that wedge processing. */
  stuckDrainTimeoutMs?: number;
  /**
   * Fraction of one interval, in [0, 1), by which this worker's recovery poll
   * is phase-shifted — an unphased fleet leases in lockstep and contends for
   * the same Postgres connections forever; the default spreads polls instead.
   */
  jitter?: () => number;
  now?: () => number;
  /** The process's database pressure gate: how many messages a drain may lease (ADR-279). */
  admission?: {
    leaseBudget(params: { batchSize: number }): Promise<number>;
  };
}

/**
 * Polling loop for the transactional process outbox. Postgres leasing in the
 * dispatcher coordinates multiple instances; this class only owns local
 * lifecycle, recovery polling, and single-flight execution.
 */
export class ProcessOutboxWorker {
  private readonly dispatcher: ProcessOutboxWorkerOptions["dispatcher"];
  private readonly logger: Logger;
  private readonly name: string;
  private readonly intervalMs: number;
  private readonly maxIdleIntervalMs: number;
  /** The delay the next recovery poll is armed with: `intervalMs` doubled per idle drain. */
  private pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly stuckDrainTimeoutMs: number;
  private readonly jitter: () => number;
  private readonly now: () => number;
  private readonly admission: ProcessOutboxWorkerOptions["admission"];

  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<DrainOutcome> | null = null;
  /** A producer notified while the current lease/drain was already running. */
  private drainRequested = false;
  private started = false;
  /** Drains the watchdog abandoned that have still not settled. */
  private abandonedDrains = 0;
  private isRefusingToDrain = false;

  constructor(options: ProcessOutboxWorkerOptions) {
    this.dispatcher = options.dispatcher;
    this.logger = options.logger;
    this.name = options.name ?? "unknown";
    this.intervalMs = Math.max(1, options.intervalMs ?? DEFAULT_INTERVAL_MS);
    this.maxIdleIntervalMs = Math.max(
      this.intervalMs,
      options.maxIdleIntervalMs ?? DEFAULT_MAX_IDLE_INTERVAL_MS,
    );
    this.pollIntervalMs = this.intervalMs;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    this.stuckDrainTimeoutMs = Math.max(
      1,
      options.stuckDrainTimeoutMs ?? DEFAULT_STUCK_DRAIN_TIMEOUT_MS,
    );
    this.jitter = options.jitter ?? Math.random;
    this.now = options.now ?? Date.now;
    this.admission = options.admission;
  }

  /** Starts an immediate drain plus the phase-shifted recovery poll. Idempotent. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.pollIntervalMs = this.intervalMs;
    const phaseMs = Math.floor(clampFraction(this.jitter()) * this.intervalMs);
    this.armPoll(phaseMs + this.intervalMs);
    this.triggerDrain();
    this.logger.info(
      { intervalMs: this.intervalMs, batchSize: this.batchSize, phaseMs },
      "ProcessOutboxWorker started",
    );
  }

  /**
   * Nudges the worker after a producer commits new outbox work. The periodic
   * poll remains the crash/restart recovery path; notifications only remove
   * avoidable latency from the healthy path, and end any idle backoff.
   */
  notify(): void {
    this.endIdleBackoff();
    this.triggerDrain();
  }

  /**
   * Stops future polls and waits for the current drain, if any. Drains the
   * watchdog already abandoned are not awaited: they are the ones that never
   * settle, so awaiting them would hold shutdown open forever.
   */
  async stop(): Promise<void> {
    if (!this.started) return;
    this.started = false;
    this.drainRequested = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.inFlight;
    this.logger.info({}, "ProcessOutboxWorker stopped");
  }

  /** One recovery poll. The next is armed once its drain settles, so it carries that verdict. */
  private armPoll(delayMs: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.started) return;
      this.triggerDrain();
      this.armPollAfterDrain();
    }, delayMs);
    this.timer.unref();
  }

  /** Re-arms a fired poll once nothing is draining, with the interval the last drain settled. */
  private armPollAfterDrain(): void {
    if (!this.started || this.timer !== null || this.inFlight !== null) return;
    this.armPoll(this.pollIntervalMs);
  }

  /** Back to `intervalMs`, re-arming a poll that was armed with a longer idle delay. */
  private endIdleBackoff(): void {
    if (this.pollIntervalMs === this.intervalMs) return;
    this.pollIntervalMs = this.intervalMs;
    if (this.started) this.armPoll(this.intervalMs);
  }

  /** A failed drain backs off like an idle one: resetting would hammer a database that is down. */
  private settleBackoff({ report, held }: DrainOutcome): void {
    if (held !== null) {
      this.endIdleBackoff();
      return;
    }
    if (!report || leasedNothing(report)) {
      this.pollIntervalMs = Math.min(this.pollIntervalMs * 2, this.maxIdleIntervalMs);
      return;
    }
    this.endIdleBackoff();
  }

  private triggerDrain(): void {
    if (!this.started) return;
    if (this.abandonedDrains >= MAX_ABANDONED_DRAINS) {
      this.refuseToDrain();
      return;
    }
    if (this.inFlight !== null) {
      // Do not overlap local drains, but do not lose a producer notification
      // that may describe work committed after the current lease query.
      this.drainRequested = true;
      return;
    }
    const drain = this.runDrain();
    this.inFlight = drain;
    // The watchdog belongs to THIS drain, so an abandoned drain settling
    // late can never disarm its successor's watchdog.
    const watchdog: DrainWatchdog = { timer: null };
    this.armWatchdog({ drain, watchdog, delayMs: this.stuckDrainTimeoutMs });
    void drain.then((outcome) => this.settleDrain({ drain, watchdog, outcome }));
  }

  /** Stuck means no progress for the threshold, so a drain still renewing its lease is re-armed. */
  private armWatchdog({
    drain,
    watchdog,
    delayMs,
  }: {
    drain: Promise<DrainOutcome>;
    watchdog: DrainWatchdog;
    delayMs: number;
  }): void {
    watchdog.timer = setTimeout(() => {
      watchdog.timer = null;
      const lastProgressAt = this.dispatcher.lastProgressAt?.();
      const quietMs = lastProgressAt === undefined ? Infinity : this.now() - lastProgressAt;
      if (quietMs < this.stuckDrainTimeoutMs) {
        this.armWatchdog({ drain, watchdog, delayMs: this.stuckDrainTimeoutMs - quietMs });
        return;
      }
      this.abandonStuckDrain(drain);
    }, delayMs);
    watchdog.timer.unref();
  }

  private refuseToDrain(): void {
    if (this.isRefusingToDrain) return;
    this.isRefusingToDrain = true;
    this.logger.error(
      {
        processName: this.name,
        abandonedDrains: this.abandonedDrains,
      },
      "ProcessOutboxWorker has abandoned too many drains without any of " +
        "them settling; refusing to start another. Deliveries in this " +
        "domain are hanging and the process manager needs attention.",
    );
  }

  private abandonStuckDrain(drain: Promise<DrainOutcome>): void {
    if (this.inFlight !== drain) return;
    // Abandon the stuck drain: clear the single-flight slot so polling
    // resumes at the base interval. The drain's `finally` guard sees `inFlight !== drain` when
    // it eventually settles, and any acknowledgement it still makes is
    // fenced by its lapsed lease (and counted as such).
    this.inFlight = null;
    this.abandonedDrains += 1;
    this.endIdleBackoff();
    incrementEsProcessOutboxStuckDrains({ processName: this.name });
    this.logger.error(
      {
        processName: this.name,
        stuckDrainTimeoutMs: this.stuckDrainTimeoutMs,
        abandonedDrains: this.abandonedDrains,
      },
      "ProcessOutboxWorker drain did not settle within the stuck-drain " +
        "threshold — abandoning it and resuming polling. A delivery in " +
        "this domain is not settling.",
    );
    if (this.drainRequested) {
      this.drainRequested = false;
      this.triggerDrain();
    }
    this.armPollAfterDrain();
  }

  private settleDrain({
    drain,
    watchdog,
    outcome,
  }: {
    drain: Promise<DrainOutcome>;
    watchdog: DrainWatchdog;
    outcome: DrainOutcome;
  }): void {
    if (watchdog.timer) clearTimeout(watchdog.timer);
    if (this.inFlight !== drain) {
      // An abandoned drain settled after all: it no longer retains its
      // batch, so give its slot back and let polling recover on its own.
      this.abandonedDrains = Math.max(0, this.abandonedDrains - 1);
      if (this.abandonedDrains < MAX_ABANDONED_DRAINS) {
        this.isRefusingToDrain = false;
      }
      return;
    }
    this.inFlight = null;
    if (this.started) this.settleBackoff(outcome);
    // A message the gate refused waits for the next poll: draining at once would lease it again.
    if (outcome.held === "message") this.drainRequested = false;
    else if (leasedFullBatch(outcome.report, outcome.leaseLimit)) this.drainRequested = true;
    if (this.drainRequested) {
      this.drainRequested = false;
      this.triggerDrain();
    }
    this.armPollAfterDrain();
  }

  private async runDrain(): Promise<DrainOutcome> {
    const ungated = { leaseLimit: this.batchSize, held: null };
    try {
      // Awaited only where there is a gate: an ungated drain still leases in the same tick.
      if (this.admission) return await this.runGatedDrain(this.admission);
      const report = await this.dispatcher.runOnce({ now: this.now(), limit: this.batchSize });
      return { ...ungated, report };
    } catch (error) {
      this.logger.warn({ error }, "ProcessOutboxWorker drain failed; the next poll will retry");
      return { ...ungated, report: undefined };
    }
  }

  private async runGatedDrain(
    admission: NonNullable<ProcessOutboxWorkerOptions["admission"]>,
  ): Promise<DrainOutcome> {
    const granted = await admission.leaseBudget({ batchSize: this.batchSize });
    // Stopped or paused while the reading was out: lease nothing.
    if (!this.started) return { report: undefined, leaseLimit: granted, held: null };
    if (granted <= 0) return { report: undefined, leaseLimit: granted, held: "drain" };
    const report = await this.dispatcher.runOnce({ now: this.now(), limit: granted });
    return { report, leaseLimit: granted, held: report.refused.length > 0 ? "message" : null };
  }
}
