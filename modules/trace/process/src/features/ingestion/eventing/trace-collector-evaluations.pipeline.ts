import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type RetentionPolicyResolver,
} from "@langwatch/eventing";

import type { TraceModule } from "../../../app/trace.app.ts";
import { erasedTraceEventGate } from "../../../eventing/erased-trace.store.ts";
import type { TraceErasedWriteService } from "../../removal/services/trace-erased-write.service.ts";
import { RecordCollectorEvaluationCommand } from "./trace-collector-evaluations.commands.ts";
import {
  collectorEvaluationReceivedEventSchema,
  TRACE_COLLECTOR_EVALUATION_AGGREGATE_TYPE,
  TRACE_COLLECTOR_EVALUATIONS_PIPELINE_NAME,
} from "./trace-collector-evaluations.events.ts";

type TraceCollectorEvaluationsDeps = {
  /** Drops an evaluation whose trace was erased; its aggregate id is the trace id. */
  erasedWrites: Pick<TraceErasedWriteService, "write">;
  retention?: RetentionPolicyResolver | undefined;
};

function collectorEvaluationCommands({ erasedWrites, retention }: TraceCollectorEvaluationsDeps) {
  const pipeline = definePipeline({
    name: TRACE_COLLECTOR_EVALUATIONS_PIPELINE_NAME,
    aggregate: defineAggregate({ type: TRACE_COLLECTOR_EVALUATION_AGGREGATE_TYPE }),
  })
    .withEvents([collectorEvaluationReceivedEventSchema])
    .withCommand("recordCollectorEvaluation", RecordCollectorEvaluationCommand)
    .withEventStoreGate(erasedTraceEventGate(erasedWrites));
  return retention === undefined ? pipeline : pipeline.withRetention(retention);
}

export type TraceCollectorEvaluationsDefinition = ReturnType<
  ReturnType<typeof collectorEvaluationCommands>["build"]
>;

/** trace_collector_evaluations records; evaluation reports each from its side (§9, T1 D1). */
export function buildTraceCollectorEvaluationsPipeline(
  deps: TraceCollectorEvaluationsDeps,
): TraceCollectorEvaluationsDefinition {
  return collectorEvaluationCommands(deps).build();
}

export const traceCollectorEvaluationsEventing = defineEventingModule({
  pipeline: TRACE_COLLECTOR_EVALUATIONS_PIPELINE_NAME,
  build: ({ app }: EventingSetup<never, TraceModule>) => app.collectorEvaluationsPipeline(),
  connect: ({ app, commands }) => app.connectCollectorEvaluations(commands),
});
