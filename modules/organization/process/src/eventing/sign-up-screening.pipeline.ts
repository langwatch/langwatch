import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type ProcessStore,
} from "@langwatch/eventing";
import {
  SIGN_UP_SCREENED_EVENT_TYPE,
  type SignUpModelNoAnswerReason,
  type SignUpScreenedEventData,
} from "@langwatch/organization-contract";
import {
  USER_DEACTIVATED_EVENT_TYPE,
  USER_ERASED_EVENT_TYPE,
  userErasedEventDataSchema,
  userLifecycleEventDataSchema,
} from "@langwatch/user-contract";

import type { OrganizationModule } from "../app/organization.app.ts";
import type { OrganizationRepositories } from "../repositories/organization.repositories.ts";
import {
  SIGN_UP_REFUSAL_DIGEST_INITIAL_STATE,
  SIGN_UP_REFUSAL_DIGEST_INTENT,
  SIGN_UP_REFUSAL_DIGEST_INTERVAL_MS,
  SIGN_UP_REFUSAL_DIGEST_PROCESS_NAME,
  signUpRefusalDigestSchema,
  signUpRefusalDigestStateSchema,
  signUpRefusalDigestWake,
} from "./sign-up-refusal-digest.process.ts";
import {
  AcceptSignUpScreeningCommand,
  RecordSignUpScreenedCommand,
  RecordSignUpScreeningRefusedCommand,
  RecordSignUpScreeningSwitchedOffCommand,
} from "./sign-up-screening.commands.ts";
import {
  SIGN_UP_SCREENING_AGGREGATE_TYPE,
  SIGN_UP_SCREENING_PIPELINE_NAME,
  signUpScreenedEventSchema,
  signUpScreeningAcceptedEventSchema,
  signUpScreeningRefusedEventSchema,
  signUpScreeningSwitchedOffEventSchema,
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

/** What the pipeline asks of #new-signups: one card per screened fact, and the flood digest. */
type SignUpScreeningAnnouncer = Readonly<{
  announce: (input: {
    screeningId: string;
    modelReason?: SignUpModelNoAnswerReason;
  }) => Promise<void>;
  digest: () => Promise<void>;
}>;

/** What the pipeline asks of the review: a deactivated account closes its open reviews. */
type SignUpReviewKeeper = Readonly<{
  switchedOff: (input: { userId: string; occurredAt: number }) => Promise<void>;
}>;

/** What the pipeline asks of the screening project's traces: the outcome on the gateway's trace. */
type SignUpScreeningTracer = Readonly<{
  recordOutcome: (input: { fact: SignUpScreenedEventData; recordedAt: number }) => Promise<void>;
}>;

type SignUpScreeningPipelineDependencies = Readonly<{
  attempts: SignUpAttemptKeeper;
  announcements: SignUpScreeningAnnouncer;
  reviews: SignUpReviewKeeper;
  traces: SignUpScreeningTracer;
  retention: Pick<ProcessStore, "deleteDispatchedBefore">;
}>;

/** The door links the account in the same request; the wait lets the card name it. */
export const SIGN_UP_CARD_DELAY_MS = 15_000;

function signUpScreeningCommands({
  attempts,
  announcements,
  reviews,
  traces,
  retention,
}: SignUpScreeningPipelineDependencies) {
  return (
    definePipeline({
      name: SIGN_UP_SCREENING_PIPELINE_NAME,
      aggregate: defineAggregate({ type: SIGN_UP_SCREENING_AGGREGATE_TYPE }),
    })
      .withEvents([
        signUpScreenedEventSchema,
        signUpScreeningAcceptedEventSchema,
        signUpScreeningSwitchedOffEventSchema,
        signUpScreeningRefusedEventSchema,
      ])
      .withCommand("recordSignUpScreened", RecordSignUpScreenedCommand)
      .withCommand("acceptSignUpScreening", AcceptSignUpScreeningCommand)
      .withCommand("recordSignUpScreeningSwitchedOff", RecordSignUpScreeningSwitchedOffCommand)
      .withCommand("recordSignUpScreeningRefused", RecordSignUpScreeningRefusedCommand)
      // Slack down never reaches the sign-up: the card is a worker reaction, retried until posted.
      .withEventSubscriber("signUpScreenedCard", {
        events: [SIGN_UP_SCREENED_EVENT_TYPE],
        delay: SIGN_UP_CARD_DELAY_MS,
        handler: async (event) => {
          if (event.type !== SIGN_UP_SCREENED_EVENT_TYPE) return;
          const { screeningId, modelReason } = event.data;
          await announcements.announce({ screeningId, ...(modelReason ? { modelReason } : {}) });
        },
      })
      // The outcome joins the gateway call's trace in the screening project, never the sign-up.
      .withEventSubscriber("signUpScreenedTrace", {
        events: [SIGN_UP_SCREENED_EVENT_TYPE],
        handler: async (event) => {
          if (event.type !== SIGN_UP_SCREENED_EVENT_TYPE) return;
          await traces.recordOutcome({ fact: event.data, recordedAt: event.createdAt });
        },
      })
      .withProcessManager(SIGN_UP_REFUSAL_DIGEST_PROCESS_NAME, (pm) =>
        pm
          .state(signUpRefusalDigestStateSchema, SIGN_UP_REFUSAL_DIGEST_INITIAL_STATE)
          .schedule({ everyMs: SIGN_UP_REFUSAL_DIGEST_INTERVAL_MS })
          .onWake(signUpRefusalDigestWake)
          .intent(SIGN_UP_REFUSAL_DIGEST_INTENT, signUpRefusalDigestSchema, () =>
            announcements.digest(),
          )
          .outbox({ leaseDurationMs: 5 * 60 * 1000, maxAttempts: 5 }),
      )
      .withProcessManager(SIGN_UP_ATTEMPT_SWEEP_PROCESS_NAME, (pm) =>
        pm
          .state(signUpAttemptSweepStateSchema, SIGN_UP_ATTEMPT_SWEEP_INITIAL_STATE)
          .schedule({ everyMs: SIGN_UP_ATTEMPT_SWEEP_INTERVAL_MS })
          .onWake(signUpAttemptSweepWake)
          .intent(
            SIGN_UP_ATTEMPT_SWEEP_INTENT,
            signUpAttemptSweepSchema,
            runSignUpAttemptSweep({ sweep: () => attempts.sweep(), retention }),
          )
          .outbox({ leaseDurationMs: 5 * 60 * 1000, maxAttempts: 3 }),
      )
      .withPeerSubscriber("signUpAttemptsUserErased", {
        eventType: USER_ERASED_EVENT_TYPE,
        data: userErasedEventDataSchema.pick({ userId: true }),
        handle: ({ userId }) => attempts.eraseForUser({ userId }),
      })
      // A suspension (ADR-209) deactivates the account; its open review closes as switched off.
      .withPeerSubscriber("signUpReviewUserDeactivated", {
        eventType: USER_DEACTIVATED_EVENT_TYPE,
        data: userLifecycleEventDataSchema.pick({ userId: true, occurredAt: true }),
        handle: ({ userId, occurredAt }) => reviews.switchedOff({ userId, occurredAt }),
      })
  );
}

export type SignUpScreeningDefinition = ReturnType<
  ReturnType<typeof signUpScreeningCommands>["build"]
>;

/** signup_screening: the screened fact, its card, trace and digest, review, sweep and erasure. */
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
