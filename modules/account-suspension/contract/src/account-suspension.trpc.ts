/**
 * Every `accountSuspension.*` procedure, declared once: the Ops suspensions page. Each asks
 * `ops:manage` on the platform. Spec: modules/account-suspension/specs/account-suspension.feature
 */
import { defineTrpcContract } from "@langwatch/module";
import { z } from "zod";

import {
  accountSuspensionCeremonySchema,
  accountSuspensionDecidedSchema,
  accountSuspensionDecisionSchema,
  accountSuspensionListSchema,
  accountSuspensionPreviewListSchema,
  accountSuspensionSignedDecisionSchema,
  accountSuspensionUserInputSchema,
} from "./account-suspension.ts";

export const accountSuspensionTrpc = defineTrpcContract("accountSuspension")
  .query("overview")
  .withInput(z.void())
  .withOutput(accountSuspensionListSchema)

  .query("preview")
  .withInput(accountSuspensionUserInputSchema)
  .withOutput(accountSuspensionPreviewListSchema)

  .mutation("decisionOptions")
  .withInput(accountSuspensionDecisionSchema)
  .withOutput(accountSuspensionCeremonySchema)

  .mutation("decide")
  .withInput(accountSuspensionSignedDecisionSchema)
  .withOutput(accountSuspensionDecidedSchema)
  .build();
