/**
 * account-suspension switches off an account whose company the sign-up screening refused in
 * enforce (ADR-223), from its own side: it already depends on organization, so organization
 * calling it back would be a peer cycle. Spec: specs/auth/sign-up-screening.feature
 */
import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";
import {
  SIGN_UP_SCREENING_REFUSED_EVENT_TYPE,
  signUpScreeningRefusedEventDataSchema,
} from "@langwatch/organization-contract";

import type { AccountSuspensionModule } from "../app/account-suspension.app.ts";
import type { AccountSuspensionRepositories } from "../repositories/account-suspension.repositories.ts";

const ACCOUNT_SUSPENSION_SIGN_UP_REFUSAL_PIPELINE_NAME =
  "account_suspension_sign_up_refusal" as const;

function buildAccountSuspensionSignUpRefusal({
  app,
}: EventingSetup<
  unknown,
  Pick<AccountSuspensionModule, "suspendForRefusedCompany">
>): StaticPipelineDefinition<never> {
  return (
    definePipeline({
      name: ACCOUNT_SUSPENSION_SIGN_UP_REFUSAL_PIPELINE_NAME,
      // `global`: account-suspension appends no events here; it only reacts to organization's fact.
      aggregate: defineAggregate({ type: "global" }),
    })
      .withEvents([])
      // Once per screening: a redelivery finds the suspension that screening already made.
      .withPeerSubscriber("accountSuspensionSignUpScreeningRefused", {
        eventType: SIGN_UP_SCREENING_REFUSED_EVENT_TYPE,
        data: signUpScreeningRefusedEventDataSchema,
        handle: ({ userId, screeningId }) => app.suspendForRefusedCompany({ userId, screeningId }),
      })
      .build()
  );
}

export const accountSuspensionSignUpRefusalEventing = defineEventingModule({
  pipeline: ACCOUNT_SUSPENSION_SIGN_UP_REFUSAL_PIPELINE_NAME,
  build: (setup: EventingSetup<AccountSuspensionRepositories, AccountSuspensionModule>) =>
    buildAccountSuspensionSignUpRefusal(setup),
});
