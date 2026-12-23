import { performance } from "node:perf_hooks";

import type { Logger } from "@langwatch/observability";

import {
  addEsProcessOutboxPressurePausedSeconds,
  incrementEsProcessOutboxPressureHeld,
  setEsProcessOutboxPressureLimit,
} from "../../metrics.ts";

/** `observe` measures, logs and counts what `enforce` would hold, and admits everything. */
export type DatabasePressureMode = (typeof DATABASE_PRESSURE_MODES)[number];

/** What a composition states about the gate; absent or `off` leaves outbox work unbounded. */
export interface OutboxDatabasePressureOptions {
  mode: DatabasePressureMode;
  /** The probe time under which the database never reads as busy. */
  floorMs?: number;
  /** The most intents one process runs at once while the database stays calm. */
  maxLimit?: number;
}

/** What a deployment that states no mode runs: the one place the default is decided. */
export const DEFAULT_DATABASE_PRESSURE_MODE: DatabasePressureMode = "enforce";
export const DATABASE_PRESSURE_MODES = ["off", "observe", "enforce"] as const;
export const DEFAULT_DATABASE_PRESSURE_FLOOR_MS = 10;
export const DEFAULT_DATABASE_PRESSURE_MAX_LIMIT = 32;
const READING_INTERVAL_MS = 500;
/** Each wait is the interval scaled into [0.75, 1.25), so processes do not read in step. */
const READING_JITTER = 0.5;
const SMOOTHING_KEPT = 0.7;
/** Busy means this many times the quietest probe of the window, or the floor if that is more. */
const BUSY_OVER_QUIETEST = 3;
const QUIETEST_WINDOW_MS = 5 * 60 * 1000;
const MAX_PAUSE_MS = 30_000;

export interface DatabasePressureGateOptions {
  /** One trivial statement against the database the outbox shares; a rejection reads as busy. */
  probe: () => Promise<void>;
  mode: Exclude<DatabasePressureMode, "off">;
  logger: Logger;
  floorMs?: number;
  maxLimit?: number;
  /** Monotonic milliseconds; injectable so a test owns the clock. */
  now?: () => number;
  /** A draw in `[0, 1)` for the reading jitter; injectable for tests. */
  random?: () => number;
}

/** What the gate holds now, for a log line or a benchmark timeline. */
export interface DatabasePressureSnapshot {
  limit: number;
  paused: boolean;
  inFlight: number;
  smoothedProbeMs: number | null;
}

/**
 * One per worker process, shared by every outbox (ADR-279). It bounds the intents running at
 * once by how long a trivial probe takes: the bound halves on a slow reading, pauses at
 * nothing, and grows by one per calm reading.
 */
export class DatabasePressureGate {
  private readonly probe: () => Promise<void>;
  private readonly mode: Exclude<DatabasePressureMode, "off">;
  private readonly logger: Logger;
  private readonly floorMs: number;
  private readonly maxLimit: number;
  private readonly now: () => number;
  private readonly random: () => number;

  private limit = 1;
  private inFlight = 0;
  /** Messages granted to drains that have not settled yet. */
  private granted = 0;
  /** A paused gate granted its one message and it has not started yet. */
  private trickling = false;
  private paused = false;
  /** When the pause began or last let one intent start: the maximum pause runs from here. */
  private pauseMarkAt = 0;
  /** Up to where paused time has been counted. */
  private pauseCountedAt = 0;
  private nextReadingAt = Number.NEGATIVE_INFINITY;
  private reading: Promise<void> | null = null;
  private smoothedProbeMs: number | null = null;
  private readonly probes: { at: number; ms: number }[] = [];

  constructor(options: DatabasePressureGateOptions) {
    this.probe = options.probe;
    this.mode = options.mode;
    this.logger = options.logger;
    this.floorMs = options.floorMs ?? DEFAULT_DATABASE_PRESSURE_FLOOR_MS;
    this.maxLimit = Math.max(1, options.maxLimit ?? DEFAULT_DATABASE_PRESSURE_MAX_LIMIT);
    this.now = options.now ?? (() => performance.now());
    this.random = options.random ?? Math.random;
  }

  /**
   * How many messages an outbox may lease now, after a reading if the last one is old. The grant
   * is held against the bound until `returnBudget`, so outboxes never lease past it between them.
   */
  async leaseBudget({ batchSize }: { batchSize: number }): Promise<number> {
    await this.refresh();
    const room = this.leaseRoom();
    if (room <= 0) incrementEsProcessOutboxPressureHeld({ mode: this.mode, held: "drain" });
    const granted = this.mode === "observe" ? batchSize : Math.min(batchSize, room);
    if (granted > 0 && this.paused && this.mode === "enforce") this.trickling = true;
    this.granted += granted;
    return granted;
  }

  /** The drain a grant was for has settled, whatever it leased. */
  returnBudget({ granted }: { granted: number }): void {
    this.granted = Math.max(0, this.granted - granted);
    if (this.granted === 0) this.trickling = false;
  }

  /** Takes a slot for one intent; a refusal means hand the message back un-attempted. */
  tryAcquire(): boolean {
    if (this.intentRoom() <= 0) {
      incrementEsProcessOutboxPressureHeld({ mode: this.mode, held: "intent" });
      if (this.mode !== "observe") return false;
    }
    // The maximum pause runs again from an intent that started, not from a drain that found none.
    if (this.trickling) this.pauseMarkAt = this.now();
    this.trickling = false;
    this.inFlight += 1;
    return true;
  }

  release(): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
  }

  snapshot(): DatabasePressureSnapshot {
    return {
      limit: this.limit,
      paused: this.paused,
      inFlight: this.inFlight,
      smoothedProbeMs: this.smoothedProbeMs,
    };
  }

  private async refresh(): Promise<void> {
    if (this.now() < this.nextReadingAt) return;
    this.reading ??= this.read().finally(() => {
      this.reading = null;
    });
    await this.reading;
  }

  /** While paused, one message is granted each maximum pause, so work never starves silently. */
  private leaseRoom(): number {
    if (!this.paused) return Math.max(0, this.limit - this.granted);
    const due = this.now() - this.pauseMarkAt >= MAX_PAUSE_MS;
    return due && this.granted === 0 && this.inFlight === 0 ? 1 : 0;
  }

  /** Short of the bound only when it fell after the lease; paused, only the trickled one runs. */
  private intentRoom(): number {
    if (this.paused) return this.trickling && this.inFlight === 0 ? 1 : 0;
    return Math.max(0, this.limit - this.inFlight);
  }

  private async read(): Promise<void> {
    const busy = await this.isBusy();
    const at = this.now();
    if (this.paused) {
      addEsProcessOutboxPressurePausedSeconds({
        mode: this.mode,
        seconds: Math.max(0, at - this.pauseCountedAt) / 1000,
      });
      this.pauseCountedAt = at;
    }
    if (busy) this.tighten(at);
    else this.loosen();
    const jitter = 1 - READING_JITTER / 2 + this.random() * READING_JITTER;
    this.nextReadingAt = at + READING_INTERVAL_MS * jitter;
    setEsProcessOutboxPressureLimit({ mode: this.mode, limit: this.paused ? 0 : this.limit });
  }

  private tighten(at: number): void {
    if (this.paused) return;
    if (this.limit > 1) {
      this.limit = Math.floor(this.limit / 2);
      return;
    }
    this.paused = true;
    this.pauseMarkAt = at;
    this.pauseCountedAt = at;
    this.logger.info(this.fields(), "Outbox work paused: the database probe reads as busy");
  }

  private loosen(): void {
    if (this.paused) {
      this.paused = false;
      this.logger.info(this.fields(), "Outbox work resumed: the database probe calmed");
      return;
    }
    this.limit = Math.min(this.maxLimit, this.limit + 1);
  }

  private async isBusy(): Promise<boolean> {
    const startedAt = this.now();
    try {
      await this.probe();
    } catch {
      return true;
    }
    const at = this.now();
    const ms = at - startedAt;
    this.smoothedProbeMs =
      this.smoothedProbeMs === null
        ? ms
        : this.smoothedProbeMs * SMOOTHING_KEPT + ms * (1 - SMOOTHING_KEPT);
    while (this.probes[0] && at - this.probes[0].at > QUIETEST_WINDOW_MS) this.probes.shift();
    this.probes.push({ at, ms });
    return this.smoothedProbeMs > this.busyOverMs();
  }

  private busyOverMs(): number {
    if (this.probes.length === 0) return this.floorMs;
    const quietest = this.probes.reduce((least, probe) => Math.min(least, probe.ms), Infinity);
    return Math.max(this.floorMs, quietest * BUSY_OVER_QUIETEST);
  }

  private fields(): Record<string, unknown> {
    return {
      mode: this.mode,
      smoothedProbeMs: this.smoothedProbeMs === null ? null : Math.round(this.smoothedProbeMs),
      busyOverMs: Math.round(this.busyOverMs()),
      inFlight: this.inFlight,
    };
  }
}
