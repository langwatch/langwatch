import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";
import { nowInstant } from "@langwatch/time";

import type { OpsModule } from "../app/ops.app.ts";
import type { OpsRepositories } from "../repositories/ops.repositories.ts";
import {
  MODEL_SHUTDOWN_MAIL_PROCESS_NAME,
  type ModelShutdownMailRunDeps,
} from "./ops-model-shutdown-mail.intent.ts";
import { modelShutdownMailPM } from "./ops-model-shutdown-mail.process.ts";

export const MODEL_SHUTDOWN_MAIL_PIPELINE_NAME = "ops_model_shutdown_mail";

/**
 * The daily run of the email before a model shuts down, a scheduled process with no events of its
 * own. `global`, like the other maintenance pipelines: a run walks every organization.
 * Spec: modules/ops/specs/model-shutdown-mail.feature
 */
export function buildOpsModelShutdownMailPipeline(
  deps: ModelShutdownMailRunDeps,
): StaticPipelineDefinition<never> {
  return definePipeline({
    name: MODEL_SHUTDOWN_MAIL_PIPELINE_NAME,
    aggregate: defineAggregate({ type: "global" }),
  })
    .withEvents([])
    .withProcessManager(MODEL_SHUTDOWN_MAIL_PROCESS_NAME, modelShutdownMailPM(deps))
    .build();
}

/** The pipeline over only the one app operation it calls. */
function buildModelShutdownMail({
  app,
  processStore,
}: EventingSetup<
  unknown,
  Pick<OpsModule, "sendModelShutdownMails">
>): StaticPipelineDefinition<never> {
  return buildOpsModelShutdownMailPipeline({
    sendMails: () => app.sendModelShutdownMails(),
    deleteDispatchedBefore: (params) => processStore.deleteDispatchedBefore(params),
    now: () => nowInstant().epochMilliseconds,
  });
}

export const modelShutdownMailEventing = defineEventingModule({
  pipeline: MODEL_SHUTDOWN_MAIL_PIPELINE_NAME,
  build: (setup: EventingSetup<OpsRepositories, OpsModule>) => buildModelShutdownMail(setup),
});
