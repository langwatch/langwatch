import { performance } from "node:perf_hooks";

import type { Logger } from "@langwatch/observability";

import {
  addEsProcessOutboxPressurePausedSeconds,
  incrementEsProcessOutboxPressureHeld,
  setEsProcessOutboxPressureLimit,
} from "../../metrics.ts";

/** `observe` measures, logs and estimates what `enforce` would hold, and admits everything. */
export type DatabasePressureMode = (typeof DATABASE_PRESSURE_MODES)[number];

/** What a composition states about the gate; absent or `off` leaves outbox work unbounded. */
export interface OutboxDatabasePressureOptions {
  mode: DatabasePressureMode;
  /** The probe time under which the database never reads as busy. */
  floorMs?: number;
  /** The most intents one process runs at once while the database stays calm. */
  maxLimit?: number;
  /** One trivial statement on a connection nothing else uses; absent falls back to the store's. */
  probe?: () => Promise<void>;
}

/** What a deployment that states no mode runs: the one place the default is decided. */
export const DEFAULT_DATABASE_PRESSURE_MODE: DatabasePressureMode = "observe";
export const DATABASE_PRESSURE_MODES = ["off", "observe", "enforce"] as const;
export const DEFAULT_DATABASE_PRESSURE_FLOOR_MS = 2;
export const DEFAULT_DATABASE_PRESSURE_MAX_LIMIT = 32;
const READING_INTERVAL_MS = 500;
/** Each wait is the interval scaled into [0.75, 1.25), so processes do not read in step. */
const READING_JITTER = 0.5;
/** A slow probe weighs on the readings after it: bursts are how a busy database shows here. */
const SMOOTHING_KEPT = 0.7;
/** Busy means this many times the quietest probe of the window, or the floor if that is more. */
const BUSY_OVER_QUIETEST = 3;
const QUIETEST_WINDOW_MS = 60 * 60 * 1000;
const QUIETEST_BUCKET_MS = 60 * 1000;
/** A probe that has not answered by now reads as busy, so one hung statement holds no reading. */
const PROBE_DEADLINE_MS = 2_000;
/** A probe after this long idle may pay for a new connection: it is taken again at once. */
const COLD_PROBE_GAP_MS = 5_000;
/** A probe that may be opening its connection gets this long before its silence reads as busy. */
const COLD_PROBE_GRACE_MS = 10_000;
/** The longest work stands still for want of room, paused or full, before one intent starts. */
const MAX_PAUSE_MS = 30_000;
/** Observing holds nothing, so its lines say what would have happened, never that it did. */
const PAUSE_LINES = {
  enforce: "Outbox work paused: the database probe reads as busy",
  observe: "Outbox work would pause: the database probe reads as busy",
} as const;
const RESUME_LINES = {
  enforce: "Outbox work resumed: the database probe calmed",
  observe: "Outbox work would resume: the database probe calmed",
} as const;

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
  private paused = false;
  /** The maximum pause runs from the last start, or from the reading that took the last room. */
  private noRoomMarkAt = 0;
  /** Up to where paused time has been counted. */
  private pauseCountedAt = 0;
  private nextReadingAt = Number.NEGATIVE_INFINITY;
  private reading: Promise<void> | null = null;
  private smoothedProbeMs: number | null = null;
  /** The quietest probe of each minute of the window, oldest first. */
  private readonly quietest: { bucket: number; ms: number }[] = [];
  /** The first probe pays for opening its connection, so it is not a reading. */
  private warmed = false;
  private lastProbeAt = Number.NEGATIVE_INFINITY;
  private coldGraceUntil = 0;
  /** One grace per answered probe, however late, so one that never answers still reads as busy. */
  private graceLeft = true;
  /** The probe not yet settled: it may outlive its deadline, and no other starts beside it. */
  private pendingProbe: Promise<void> | null = null;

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
   * How many messages an outbox may lease now, after a reading if the last one is old. Nothing
   * is held for the caller: `tryAcquire` is the bound, and a message past it goes back unspent.
   */
  async leaseBudget({ batchSize }: { batchSize: number }): Promise<number> {
    // Observing never waits on the database: the reading lands for the next drain.
    if (this.mode === "observe") void this.refresh();
    else await this.refresh();
    const room = this.room();
    if (room <= 0) incrementEsProcessOutboxPressureHeld({ mode: this.mode, held: "drain" });
    return this.mode === "observe" ? batchSize : Math.min(batchSize, room);
  }

  /** Takes a slot for one intent; a refusal means hand the message back un-attempted. */
  tryAcquire(): boolean {
    if (this.room() > 0) {
      this.noRoomMarkAt = this.now();
    } else {
      // Observing starts it all the same, and leaves the mark where enforcing would have.
      incrementEsProcessOutboxPressureHeld({ mode: this.mode, held: "intent" });
      if (this.mode !== "observe") return false;
    }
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

  /** Without a free slot one intent starts each maximum pause, so hung work starves nobody. */
  private room(): number {
    const free = this.freeSlots();
    if (free > 0) return free;
    return this.now() - this.noRoomMarkAt >= MAX_PAUSE_MS ? 1 : 0;
  }

  private freeSlots(): number {
    return this.paused ? 0 : Math.max(0, this.limit - this.inFlight);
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
    if (busy === true) this.tighten(at);
    else if (busy === false) this.loosen();
    const jitter = 1 - READING_JITTER / 2 + this.random() * READING_JITTER;
    this.nextReadingAt = at + READING_INTERVAL_MS * jitter;
    setEsProcessOutboxPressureLimit({ mode: this.mode, limit: this.paused ? 0 : this.limit });
  }

  private tighten(at: number): void {
    if (this.paused) return;
    const hadRoom = this.freeSlots() > 0;
    if (this.limit > 1) this.limit = Math.floor(this.limit / 2);
    else this.pause(at);
    if (hadRoom && this.freeSlots() === 0) this.noRoomMarkAt = at;
  }

  private pause(at: number): void {
    this.paused = true;
    this.pauseCountedAt = at;
    this.logger.info(this.fields(), PAUSE_LINES[this.mode]);
  }

  private loosen(): void {
    if (this.paused) {
      this.paused = false;
      this.logger.info(this.fields(), RESUME_LINES[this.mode]);
      return;
    }
    this.limit = Math.min(this.maxLimit, this.limit + 1);
  }

  /** Null when the probe was no reading: it may have paid for a new connection. */
  private async isBusy(): Promise<boolean | null> {
    const startedAt = this.now();
    const isCold = startedAt - this.lastProbeAt > COLD_PROBE_GAP_MS;
    if (isCold && this.graceLeft) {
      this.graceLeft = false;
      this.coldGraceUntil = startedAt + COLD_PROBE_GRACE_MS;
    }
    try {
      await this.probeWithinDeadline();
    } catch (error) {
      this.lastProbeAt = this.now();
      // Still opening its connection, perhaps: no reading until the grace is spent.
      if (this.lastProbeAt < this.coldGraceUntil) return null;
      this.logger.debug({ error }, "Outbox gate probe failed; it reads as busy");
      return true;
    }
    const at = this.now();
    const ms = at - startedAt;
    const idleFor = startedAt - this.lastProbeAt;
    this.lastProbeAt = at;
    if (!this.warmed) {
      this.warmed = true;
      return null;
    }
    if (idleFor > COLD_PROBE_GAP_MS) return this.isBusy();
    this.smoothedProbeMs =
      this.smoothedProbeMs === null
        ? ms
        : this.smoothedProbeMs * SMOOTHING_KEPT + ms * (1 - SMOOTHING_KEPT);
    this.noteQuietest({ at, ms });
    return this.smoothedProbeMs > this.busyOverMs();
  }

  private async probeWithinDeadline(): Promise<void> {
    // Rejects, which reads as busy: a second statement would only take another pool slot.
    if (this.pendingProbe !== null) throw new Error("the last probe is still unanswered");
    // Not tied to the deadline: a connection slow to open is healthy once it answers.
    this.pendingProbe = this.probe()
      .then(() => this.endGrace())
      .finally(() => {
        this.pendingProbe = null;
      });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("probe deadline")), PROBE_DEADLINE_MS);
    });
    try {
      await Promise.race([this.pendingProbe, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** An answer ends the running grace and earns the next one. */
  private endGrace(): void {
    this.coldGraceUntil = 0;
    this.graceLeft = true;
  }

  private noteQuietest({ at, ms }: { at: number; ms: number }): void {
    const bucket = Math.floor(at / QUIETEST_BUCKET_MS);
    const oldest = bucket - QUIETEST_WINDOW_MS / QUIETEST_BUCKET_MS;
    while (this.quietest[0] && this.quietest[0].bucket <= oldest) this.quietest.shift();
    const last = this.quietest.at(-1);
    if (last?.bucket === bucket) last.ms = Math.min(last.ms, ms);
    else this.quietest.push({ bucket, ms });
  }

  private busyOverMs(): number {
    if (this.quietest.length === 0) return this.floorMs;
    const quietest = this.quietest.reduce((least, minute) => Math.min(least, minute.ms), Infinity);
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
