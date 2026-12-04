import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
} from "@langwatch/eventing";

import type { OrganizationModule } from "../app/organization.app.ts";
import type { OrganizationRepositories } from "../repositories/organization.repositories.ts";
import { RecordSignUpScreenedCommand } from "./sign-up-screening.commands.ts";
import {
  SIGN_UP_SCREENING_AGGREGATE_TYPE,
  SIGN_UP_SCREENING_PIPELINE_NAME,
  signUpScreenedEventSchema,
} from "./sign-up-screening.events.ts";

function signUpScreeningCommands() {
  return definePipeline({
    name: SIGN_UP_SCREENING_PIPELINE_NAME,
    aggregate: defineAggregate({ type: SIGN_UP_SCREENING_AGGREGATE_TYPE }),
  })
    .withEvents([signUpScreenedEventSchema])
    .withCommand("recordSignUpScreened", RecordSignUpScreenedCommand);
}

export type SignUpScreeningDefinition = ReturnType<
  ReturnType<typeof signUpScreeningCommands>["build"]
>;

/** signup_screening: the screened fact (ADR-219); its Slack card and sweep come later. */
export function buildSignUpScreeningPipeline(): SignUpScreeningDefinition {
  return signUpScreeningCommands().build();
}

export const signUpScreeningEventing = defineEventingModule({
  pipeline: SIGN_UP_SCREENING_PIPELINE_NAME,
  build: ({ app }: EventingSetup<OrganizationRepositories, OrganizationModule>) =>
    app.signUpScreeningPipeline(),
  connect: ({ app, commands }) => app.connectSignUpScreening(commands),
});
