import { createLogger } from "@langwatch/observability";

import { GATEWAY_REALTIME_SESSION_ERASURE_SWEEP_PROCESS_NAME } from "./gateway-realtime-session-erasure-sweep.process.ts";

const logger = createLogger("langwatch:gateway:realtime-session-erasure-sweep");

/** One outbox row per tick, pruned on the schedule every other recurring process uses. */
const SWEEP_ROW_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export interface GatewayRealtimeSessionErasureSweepDeps {
  /** One sweep over every erased session's tombstone. */
  sweep: () => Promise<unknown>;
  deleteDispatchedBefore: (params: { processName: string; before: number }) => Promise<number>;
  now?: () => number;
}

export function runGatewayRealtimeSessionErasureSweep(
  deps: GatewayRealtimeSessionErasureSweepDeps,
): () => Promise<void> {
  return async (): Promise<void> => {
    const startedAt = (deps.now ?? Date.now)();
    await deps.sweep();

    try {
      await deps.deleteDispatchedBefore({
        processName: GATEWAY_REALTIME_SESSION_ERASURE_SWEEP_PROCESS_NAME,
        before: startedAt - SWEEP_ROW_RETENTION_MS,
      });
    } catch (error) {
      logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        "Voice session erasure sweep outbox retention failed",
      );
    }
  };
}
