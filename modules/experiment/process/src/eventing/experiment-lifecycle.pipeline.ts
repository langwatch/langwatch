import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type Projection,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";
import {
  EXPERIMENT_LIFECYCLE_AGGREGATE_TYPE,
  EXPERIMENT_LIFECYCLE_PIPELINE_NAME,
} from "@langwatch/experiment-contract";
import { USER_ERASED_EVENT_TYPE, userErasedEventDataSchema } from "@langwatch/user-contract";

import type { ExperimentModule } from "../app/experiment.app.ts";
import {
  RecordExperimentRanCommand,
  experimentRanEventSchema,
  type ExperimentLifecycleEvent,
  type RecordExperimentRanCommandData,
} from "./experiment-lifecycle.commands.ts";

export type ExperimentLifecyclePipeline = StaticPipelineDefinition<
  ExperimentLifecycleEvent,
  Record<string, Projection>,
  { name: "recordExperimentRan"; payload: RecordExperimentRanCommandData }
>;

/** What the pipeline needs of the app: experiment's own rows on an account's erasure. */
export type ExperimentLifecycleWork = Readonly<{
  forgetUser(
    input: Readonly<{ userId: string; erasedProjectIds: readonly string[] }>,
  ): Promise<void>;
}>;

/**
 * experiment_lifecycle: experiment records its facts; peers react from their own side (§9), as
 * experiment does here when user records an account erased (§9.1).
 */
export function buildExperimentLifecyclePipeline(
  work: ExperimentLifecycleWork,
): ExperimentLifecyclePipeline {
  return definePipeline({
    name: EXPERIMENT_LIFECYCLE_PIPELINE_NAME,
    aggregate: defineAggregate({ type: EXPERIMENT_LIFECYCLE_AGGREGATE_TYPE }),
  })
    .withEvents([experimentRanEventSchema])
    .withCommand("recordExperimentRan", RecordExperimentRanCommand)
    .withPeerSubscriber("experimentUserErased", {
      eventType: USER_ERASED_EVENT_TYPE,
      data: userErasedEventDataSchema,
      handle: ({ userId, erasedProjectIds }) =>
        work.forgetUser({ userId, erasedProjectIds: erasedProjectIds ?? [] }),
    })
    .build();
}

export const experimentLifecycleEventing = defineEventingModule({
  pipeline: EXPERIMENT_LIFECYCLE_PIPELINE_NAME,
  build: ({ app }: EventingSetup<never, ExperimentModule>) => app.lifecyclePipeline(),
  connect: ({ app, commands }) => app.connectLifecycleCommands(commands),
});
