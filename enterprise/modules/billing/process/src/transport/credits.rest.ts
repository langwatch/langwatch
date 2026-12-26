// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * GET /api/credits (ADR-250 d. 19): the Credits box for an API key, read with the box's own
 * permission, organization:view, asked at the organisation. Spec: specs/credits-api.feature.
 */
import {
  canonicalBaseResponses,
  defineRestRouter,
  MANAGEMENT_API_VERSION,
} from "@langwatch/api/rest";
import { creditsApiReadSchema } from "@langwatch/enterprise-billing-contract";

import { creditsApiReadOf } from "../rules/credit-summary.rules.ts";
import { BillingCreditsApi } from "./credits.trpc.ts";

export const creditsRest = defineRestRouter(BillingCreditsApi)
  .withNamespace("credits")
  .withVersion(MANAGEMENT_API_VERSION)
  .get("/", "getApiCredits")
  .withCredential("api_key")
  .withPermission("organization:view", { at: "organization" })
  .withOutput(creditsApiReadSchema)
  .withDocs({
    tags: ["Credits"],
    summary: "Read the organisation's credits",
    description:
      "The organisation's prepaid credit balance, what credits paid this month, and auto top-up with its monthly limit. Requires organization:view at the organization.",
    responses: canonicalBaseResponses,
  })
  .handle(async ({ app, scope }) =>
    creditsApiReadOf({ summary: await app.creditsSummary({ organizationId: scope.id }) }),
  )
  .build();
