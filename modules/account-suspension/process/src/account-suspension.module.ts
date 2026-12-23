import type { AccountSuspensionApi } from "@langwatch/account-suspension-contract";
import { defineProcessModule, type PublishedProcessModule } from "@langwatch/process";

import { AccountSuspensionModule } from "./app/account-suspension.app.ts";
import { accountSuspensionSignUpRefusalEventing } from "./eventing/account-suspension-sign-up-refusal.pipeline.ts";
import { accountSuspensionSweepEventing } from "./eventing/account-suspension-sweep.pipeline.ts";
import { accountSuspensionRepositories } from "./repositories/account-suspension-repositories.registry.ts";
import { accountSuspensionTrpcTransport } from "./transport/account-suspension.trpc.ts";

export const accountSuspensionProcessModule: PublishedProcessModule<
  "account-suspension",
  AccountSuspensionApi
> = defineProcessModule("account-suspension")
  .withRepositories(accountSuspensionRepositories)
  .withApi(AccountSuspensionModule)
  .withTransports(accountSuspensionTrpcTransport)
  .withEventing(accountSuspensionSweepEventing)
  .withEventing(accountSuspensionSignUpRefusalEventing);
