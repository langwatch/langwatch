import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";

import type { GatewayModule } from "../app/gateway.app.ts";
import type { GatewayRepositories } from "../repositories/gateway.repositories.ts";
import {
  type GatewayRealtimeSessionErasureSweepDeps,
  runGatewayRealtimeSessionErasureSweep,
} from "./gateway-realtime-session-erasure-sweep.intent.ts";
import {
  GATEWAY_REALTIME_SESSION_ERASURE_SWEEP_INITIAL_STATE,
  GATEWAY_REALTIME_SESSION_ERASURE_SWEEP_INTERVAL_MS,
  GATEWAY_REALTIME_SESSION_ERASURE_SWEEP_PROCESS_NAME,
  gatewayRealtimeSessionErasureSweepSchema,
  gatewayRealtimeSessionErasureSweepStateSchema,
  gatewayRealtimeSessionErasureSweepWake,
} from "./gateway-realtime-session-erasure-sweep.process.ts";
import {
  type GatewayRealtimeSessionReconcileDeps,
  runGatewayRealtimeSessionReconcile,
} from "./gateway-realtime-session-reconcile.intent.ts";
import {
  GATEWAY_REALTIME_SESSION_RECONCILE_INITIAL_STATE,
  GATEWAY_REALTIME_SESSION_RECONCILE_INTERVAL_MS,
  GATEWAY_REALTIME_SESSION_RECONCILE_PROCESS_NAME,
  gatewayRealtimeSessionReconcileStateSchema,
  gatewayRealtimeSessionReconcileSchema,
  gatewayRealtimeSessionReconcileWake,
} from "./gateway-realtime-session-reconcile.process.ts";

const GATEWAY_REALTIME_SESSION_PIPELINE_NAME = "gateway_realtime_session_maintenance";

/** The voice reconciler and erasure sweep, hosted by the worker like every scheduled manager. */
export const gatewayRealtimeSessionEventing = defineEventingModule({
  pipeline: GATEWAY_REALTIME_SESSION_PIPELINE_NAME,
  build: ({ app, processStore }: EventingSetup<GatewayRepositories, GatewayModule>) => {
    const deleteDispatchedBefore = (params: { processName: string; before: number }) =>
      processStore.deleteDispatchedBefore(params);
    return buildGatewayRealtimeSessionMaintenancePipeline({
      reconcile: { reconcile: () => app.reconcileRealtimeSessions(), deleteDispatchedBefore },
      erasureSweep: { sweep: () => app.sweepErasedRealtimeSessions(), deleteDispatchedBefore },
    });
  },
});

// Settles brokered voice sessions whose post-call webhook never arrived. No events: the
// sweep spans every tenant, so the aggregate is `global` like the other maintenance pipelines.
function buildGatewayRealtimeSessionMaintenancePipeline({
  reconcile,
  erasureSweep,
}: {
  reconcile: GatewayRealtimeSessionReconcileDeps;
  erasureSweep: GatewayRealtimeSessionErasureSweepDeps;
}): StaticPipelineDefinition<never> {
  return (
    definePipeline({
      name: GATEWAY_REALTIME_SESSION_PIPELINE_NAME,
      aggregate: defineAggregate({ type: "global" }),
    })
      .withEvents([])
      .withProcessManager(GATEWAY_REALTIME_SESSION_RECONCILE_PROCESS_NAME, (pm) =>
        pm
          .state(
            gatewayRealtimeSessionReconcileStateSchema,
            GATEWAY_REALTIME_SESSION_RECONCILE_INITIAL_STATE,
          )
          .schedule({ everyMs: GATEWAY_REALTIME_SESSION_RECONCILE_INTERVAL_MS })
          .onWake(gatewayRealtimeSessionReconcileWake)
          .intent(
            "reconcile",
            gatewayRealtimeSessionReconcileSchema,
            runGatewayRealtimeSessionReconcile(reconcile),
          )
          // At most 25 sessions a tick, each one vendor read bounded at 10s.
          .outbox({ leaseDurationMs: 5 * 60 * 1000, maxAttempts: 3 }),
      )
      // Deletes erased sessions' tombstones once past the late-report window (ADR-217 §10).
      .withProcessManager(GATEWAY_REALTIME_SESSION_ERASURE_SWEEP_PROCESS_NAME, (pm) =>
        pm
          .state(
            gatewayRealtimeSessionErasureSweepStateSchema,
            GATEWAY_REALTIME_SESSION_ERASURE_SWEEP_INITIAL_STATE,
          )
          .schedule({ everyMs: GATEWAY_REALTIME_SESSION_ERASURE_SWEEP_INTERVAL_MS })
          .onWake(gatewayRealtimeSessionErasureSweepWake)
          .intent(
            "sweep",
            gatewayRealtimeSessionErasureSweepSchema,
            runGatewayRealtimeSessionErasureSweep(erasureSweep),
          )
          .outbox({ leaseDurationMs: 5 * 60 * 1000, maxAttempts: 3 }),
      )
      .build()
  );
}
