import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type ProcessStore,
} from "@langwatch/eventing";
import { USER_ERASED_EVENT_TYPE, userErasedEventDataSchema } from "@langwatch/user-contract";

import type { OrganizationModule } from "../app/organization.app.ts";
import type { OrganizationRepositories } from "../repositories/organization.repositories.ts";
import { RecordSignUpScreenedCommand } from "./sign-up-screening.commands.ts";
import {
  SIGN_UP_SCREENING_AGGREGATE_TYPE,
  SIGN_UP_SCREENING_PIPELINE_NAME,
  signUpScreenedEventSchema,
} from "./sign-up-screening.events.ts";
import { runSignUpAttemptSweep } from "./sign-up-screening.intent.ts";
import {
  SIGN_UP_ATTEMPT_SWEEP_INITIAL_STATE,
  SIGN_UP_ATTEMPT_SWEEP_INTENT,
  SIGN_UP_ATTEMPT_SWEEP_INTERVAL_MS,
  SIGN_UP_ATTEMPT_SWEEP_PROCESS_NAME,
  signUpAttemptSweepSchema,
  signUpAttemptSweepStateSchema,
  signUpAttemptSweepWake,
} from "./sign-up-screening.process.ts";

/** What the pipeline asks of the attempt store: the daily sweep and an erased account's rows. */
export type SignUpAttemptKeeper = Readonly<{
  sweep: () => Promise<number>;
  eraseForUser: (input: { userId: string }) => Promise<void>;
}>;

type SignUpScreeningPipelineDependencies = Readonly<{
  attempts: SignUpAttemptKeeper;
  retention: Pick<ProcessStore, "deleteDispatchedBefore">;
}>;

function signUpScreeningCommands({ attempts, retention }: SignUpScreeningPipelineDependencies) {
  return definePipeline({
    name: SIGN_UP_SCREENING_PIPELINE_NAME,
    aggregate: defineAggregate({ type: SIGN_UP_SCREENING_AGGREGATE_TYPE }),
  })
    .withEvents([signUpScreenedEventSchema])
    .withCommand("recordSignUpScreened", RecordSignUpScreenedCommand)
    .withProcessManager(SIGN_UP_ATTEMPT_SWEEP_PROCESS_NAME, (pm) =>
      pm
        .state(signUpAttemptSweepStateSchema, SIGN_UP_ATTEMPT_SWEEP_INITIAL_STATE)
        .schedule({ everyMs: SIGN_UP_ATTEMPT_SWEEP_INTERVAL_MS })
        .onWake(signUpAttemptSweepWake)
        .intent(
          SIGN_UP_ATTEMPT_SWEEP_INTENT,
          signUpAttemptSweepSchema,
          runSignUpAttemptSweep({ sweep: attempts.sweep, retention }),
        )
        .outbox({ leaseDurationMs: 5 * 60 * 1000, maxAttempts: 3 }),
    )
    .withPeerSubscriber("signUpAttemptsUserErased", {
      eventType: USER_ERASED_EVENT_TYPE,
      data: userErasedEventDataSchema.pick({ userId: true }),
      handle: ({ userId }) => attempts.eraseForUser({ userId }),
    });
}

export type SignUpScreeningDefinition = ReturnType<
  ReturnType<typeof signUpScreeningCommands>["build"]
>;

/** signup_screening: the screened fact, the daily sweep and erasure (ADR-219); the card later. */
export function buildSignUpScreeningPipeline(
  dependencies: SignUpScreeningPipelineDependencies,
): SignUpScreeningDefinition {
  return signUpScreeningCommands(dependencies).build();
}

export const signUpScreeningEventing = defineEventingModule({
  pipeline: SIGN_UP_SCREENING_PIPELINE_NAME,
  build: ({ app, processStore }: EventingSetup<OrganizationRepositories, OrganizationModule>) =>
    app.signUpScreeningPipeline({ processStore }),
  connect: ({ app, commands }) => app.connectSignUpScreening(commands),
});
