import { type Instant, nowInstant } from "@langwatch/time";

import type { GatewayRealtimeSessionRepository } from "../../../repositories/gateway-realtime-session.repository.ts";
import type { GatewaySpendErasureService } from "../../../services/gateway-spend-erasure.service.ts";

type ErasedSessions = Pick<
  GatewayRealtimeSessionRepository,
  "deleteErasedEndedBefore" | "findErasedSpendRecords"
>;
type SpendErasure = Pick<GatewaySpendErasureService, "eraseRequests">;

interface RealtimeSessionErasureSweepConfig {
  tickIntervalMs: number;
  /** How long a vendor may still send a late report; a tombstone outlives it, then goes. */
  lateReportWindowMs: number;
  /** How long after a close its spend is debited and folded, and so safe to clear. */
  spendSettledAfterMs: number;
  /** How long after a close its spend is still checked, so missed ticks are made up. */
  spendCheckedForMs: number;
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
  spendSettledAfterMs: 60 * 60 * 1000,
  spendCheckedForMs: 72 * 60 * 60 * 1000,
  batchSize: 500,
  maxBatchesPerTick: 20,
};

/**
 * Finishes erased realtime sessions (ADR-217 §10): a call open at the erasure debits its end user
 * until it closes, so its spend is cleared after that; tombstones past the late-report window are
 * deleted. One tick, `sweep`; the schedule that runs it is not this class's.
 */
export class GatewayRealtimeSessionErasureSweepService {
  private constructor(
    private readonly options: {
      sessions: ErasedSessions;
      spend: SpendErasure;
      config: RealtimeSessionErasureSweepConfig;
      now: () => Instant;
    },
  ) {}

  static create(options: {
    sessions: ErasedSessions;
    spend: SpendErasure;
    config?: RealtimeSessionErasureSweepConfig;
    now?: () => Instant;
  }): GatewayRealtimeSessionErasureSweepService {
    return new GatewayRealtimeSessionErasureSweepService({
      sessions: options.sessions,
      spend: options.spend,
      config: options.config ?? realtimeSessionErasureSweepConfig,
      now: options.now ?? nowInstant,
    });
  }

  async sweep(): Promise<{ deleted: number; cleared: number }> {
    const cleared = await this.#clearSpend();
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
    return { deleted, cleared };
  }

  async #clearSpend(): Promise<number> {
    const { sessions, spend, config, now } = this.options;
    const closedFrom = now().subtract({ milliseconds: config.spendCheckedForMs });
    const closedBefore = now().subtract({ milliseconds: config.spendSettledAfterMs });
    let cleared = 0;
    let afterId: string | undefined;
    for (let batch = 0; batch < config.maxBatchesPerTick; batch += 1) {
      const found = await sessions.findErasedSpendRecords({
        closedFrom,
        closedBefore,
        afterId,
        limit: config.batchSize,
      });
      for (const tenantId of new Set(found.map((record) => record.projectId))) {
        cleared += await spend.eraseRequests({
          tenantId,
          gatewayRequestIds: found
            .filter((record) => record.projectId === tenantId)
            .flatMap((record) => record.gatewayRequestIds),
        });
      }
      if (found.length < config.batchSize) break;
      afterId = found.at(-1)?.sessionId;
    }
    return cleared;
  }
}
