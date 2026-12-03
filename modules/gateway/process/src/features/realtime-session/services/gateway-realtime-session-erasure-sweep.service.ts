import { type Instant, nowInstant } from "@langwatch/time";

import type { GatewayRealtimeSessionRepository } from "../../../repositories/gateway-realtime-session.repository.ts";

interface RealtimeSessionErasureSweepConfig {
  tickIntervalMs: number;
  /** How long a vendor may still send a late report; a tombstone outlives it, then goes. */
  lateReportWindowMs: number;
  batchSize: number;
  maxBatchesPerTick: number;
}

/**
 * ADR-217 §10: an erased session's tombstone is kept 30 days after its close (its mint when it
 * never closed), then deleted whatever its status.
 */
export const realtimeSessionErasureSweepConfig: RealtimeSessionErasureSweepConfig = {
  tickIntervalMs: 60 * 60 * 1000,
  lateReportWindowMs: 30 * 24 * 60 * 60 * 1000,
  batchSize: 500,
  maxBatchesPerTick: 20,
};

/**
 * Deletes the tombstones of erased realtime sessions once they are past the late-report window
 * (ADR-217 §10). One tick, `sweep`; the schedule that runs it is not this class's.
 */
export class GatewayRealtimeSessionErasureSweepService {
  private constructor(
    private readonly options: {
      sessions: Pick<GatewayRealtimeSessionRepository, "deleteErasedEndedBefore">;
      config: RealtimeSessionErasureSweepConfig;
      now: () => Instant;
    },
  ) {}

  static create(options: {
    sessions: Pick<GatewayRealtimeSessionRepository, "deleteErasedEndedBefore">;
    config?: RealtimeSessionErasureSweepConfig;
    now?: () => Instant;
  }): GatewayRealtimeSessionErasureSweepService {
    return new GatewayRealtimeSessionErasureSweepService({
      sessions: options.sessions,
      config: options.config ?? realtimeSessionErasureSweepConfig,
      now: options.now ?? nowInstant,
    });
  }

  async sweep(): Promise<{ deleted: number }> {
    const { sessions, config, now } = this.options;
    const endedBefore = now().subtract({ milliseconds: config.lateReportWindowMs });
    let deleted = 0;
    for (let batch = 0; batch < config.maxBatchesPerTick; batch += 1) {
      const removed = await sessions.deleteErasedEndedBefore({
        endedBefore,
        limit: config.batchSize,
      });
      deleted += removed;
      if (removed < config.batchSize) break;
    }
    return { deleted };
  }
}
