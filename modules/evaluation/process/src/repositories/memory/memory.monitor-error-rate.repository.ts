import {
  MONITOR_ERROR_RATE_WINDOW_MS,
  monitorErrorRateBuckets,
  type MonitorErrorRateCounts,
} from "../../rules/monitor-error-rate.rules.ts";
import type {
  MonitorErrorRateRepository,
  MonitorRevisionKey,
  MonitorTopError,
} from "../monitor-error-rate.repository.ts";

type RevisionState = {
  runs: Map<number, number>;
  errors: Map<number, number>;
  setupErrors: Map<number, number>;
  messages: Map<number, Map<string, number>>;
  causes: Map<number, Map<string, string>>;
  reported: boolean;
};

function keyOf({ projectId, monitorId, monitorRevision }: MonitorRevisionKey): string {
  return `${projectId}:${monitorId}:${monitorRevision}`;
}

/** The Redis counts in one process; a refusing twin stands in for an unreachable store. */
export class MemoryMonitorErrorRateRepository implements MonitorErrorRateRepository {
  readonly #revisions = new Map<string, RevisionState>();
  /** When each monitor's stable block was last sent, by `<projectId>:<monitorId>:<digest>`. */
  readonly #stableBlocks = new Map<string, number>();

  private constructor(private readonly refuse: boolean) {}

  static create({ refuse = false }: { refuse?: boolean } = {}): MemoryMonitorErrorRateRepository {
    return new MemoryMonitorErrorRateRepository(refuse);
  }

  async record(
    input: MonitorRevisionKey & {
      outcome: "processed" | "error";
      errorMessage?: string;
      errorCause?: string | undefined;
      isSetupError?: boolean;
      now: number;
    },
  ): Promise<MonitorErrorRateCounts> {
    const state = this.#state(input);
    const buckets = monitorErrorRateBuckets(input.now);
    const [newest] = buckets;
    if (newest === undefined) return { runs: 0, errors: 0 };
    state.runs.set(newest, (state.runs.get(newest) ?? 0) + 1);
    if (input.outcome === "error") {
      state.errors.set(newest, (state.errors.get(newest) ?? 0) + 1);
      if (input.isSetupError) {
        state.setupErrors.set(newest, (state.setupErrors.get(newest) ?? 0) + 1);
      }
      if (input.errorMessage) {
        const tallies = state.messages.get(newest) ?? new Map<string, number>();
        tallies.set(input.errorMessage, (tallies.get(input.errorMessage) ?? 0) + 1);
        state.messages.set(newest, tallies);
        if (input.errorCause) {
          const causes = state.causes.get(newest) ?? new Map<string, string>();
          causes.set(input.errorMessage, input.errorCause);
          state.causes.set(newest, causes);
        }
      }
    }
    const sum = (counts: Map<number, number>) =>
      buckets.reduce((total, bucket) => total + (counts.get(bucket) ?? 0), 0);
    return {
      runs: sum(state.runs),
      errors: sum(state.errors),
      setupErrors: sum(state.setupErrors),
    };
  }

  async countRuns(input: MonitorRevisionKey & { now: number }): Promise<number> {
    const state = this.#state(input);
    return monitorErrorRateBuckets(input.now).reduce(
      (total, bucket) => total + (state.runs.get(bucket) ?? 0),
      0,
    );
  }

  async findTopErrors(input: MonitorRevisionKey & { now: number }): Promise<MonitorTopError[]> {
    const state = this.#state(input);
    const totals = new Map<string, number>();
    const causes = new Map<string, string>();
    // Oldest first, so the newest cause a message was counted with stands.
    for (const bucket of monitorErrorRateBuckets(input.now).toReversed()) {
      for (const [message, cause] of state.causes.get(bucket) ?? []) causes.set(message, cause);
    }
    for (const bucket of monitorErrorRateBuckets(input.now)) {
      for (const [message, count] of state.messages.get(bucket) ?? []) {
        totals.set(message, (totals.get(message) ?? 0) + count);
      }
    }
    return [...totals]
      .toSorted(([, left], [, right]) => right - left)
      .map(([message]) => ({ message, cause: causes.get(message) ?? null }));
  }

  async claimReport(input: MonitorRevisionKey): Promise<boolean> {
    const state = this.#state(input);
    if (state.reported) return false;
    state.reported = true;
    return true;
  }

  async releaseReport(input: MonitorRevisionKey): Promise<void> {
    this.#state(input).reported = false;
  }

  async hasStableBlock(input: {
    projectId: string;
    monitorId: string;
    digest: string;
    now: number;
    withinMs: number;
  }): Promise<boolean> {
    if (this.refuse) throw new Error("monitor error-rate store is unreachable");
    const sentAt = this.#stableBlocks.get(`${input.projectId}:${input.monitorId}:${input.digest}`);
    return (
      sentAt !== undefined &&
      input.now - sentAt < Math.min(input.withinMs, MONITOR_ERROR_RATE_WINDOW_MS)
    );
  }

  async recordStableBlock(input: {
    projectId: string;
    monitorId: string;
    digest: string;
    now: number;
  }): Promise<void> {
    if (this.refuse) throw new Error("monitor error-rate store is unreachable");
    const key = `${input.projectId}:${input.monitorId}:${input.digest}`;
    this.#stableBlocks.set(key, Math.max(this.#stableBlocks.get(key) ?? input.now, input.now));
  }

  #state(input: MonitorRevisionKey): RevisionState {
    if (this.refuse) throw new Error("monitor error-rate store is unreachable");
    const key = keyOf(input);
    let state = this.#revisions.get(key);
    if (!state) {
      state = {
        runs: new Map(),
        errors: new Map(),
        setupErrors: new Map(),
        messages: new Map(),
        causes: new Map(),
        reported: false,
      };
      this.#revisions.set(key, state);
    }
    return state;
  }
}
