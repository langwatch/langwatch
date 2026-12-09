import type { IntentSpec, WakeHandler } from "@langwatch/eventing";
import { z } from "zod";

import { realtimeSessionErasureSweepConfig } from "../features/realtime-session/services/gateway-realtime-session-erasure-sweep.service.ts";

export const GATEWAY_REALTIME_SESSION_ERASURE_SWEEP_PROCESS_NAME =
  "gatewayRealtimeSessionErasureSweep";

/** Hourly: erased sessions' tombstones go once their late-report window has passed. */
export const GATEWAY_REALTIME_SESSION_ERASURE_SWEEP_INTERVAL_MS =
  realtimeSessionErasureSweepConfig.tickIntervalMs;

export const gatewayRealtimeSessionErasureSweepSchema = z.object({
  scheduledFor: z.number().int(),
});

export const gatewayRealtimeSessionErasureSweepStateSchema = z.object({
  lastSweepAt: z.number().nullable(),
});
type GatewayRealtimeSessionErasureSweepState = z.infer<
  typeof gatewayRealtimeSessionErasureSweepStateSchema
>;

export const GATEWAY_REALTIME_SESSION_ERASURE_SWEEP_INITIAL_STATE: GatewayRealtimeSessionErasureSweepState =
  { lastSweepAt: null };

type GatewayRealtimeSessionErasureSweepIntents = {
  sweep: IntentSpec<typeof gatewayRealtimeSessionErasureSweepSchema>;
};

/** Pure and synchronous: the sweep itself is an intent, so it runs behind the outbox lease. */
export const gatewayRealtimeSessionErasureSweepWake: WakeHandler<
  GatewayRealtimeSessionErasureSweepState,
  GatewayRealtimeSessionErasureSweepIntents
> = (_state, ctx) => ({
  state: { lastSweepAt: ctx.at },
  intents: [ctx.intent("sweep", `sweep:${ctx.at}`, { scheduledFor: ctx.at })],
});
