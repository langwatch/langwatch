// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * The `credits.*` procedures, declared once (ADR-250): the Credits box's summary, read with
 * organization:view; buying credits through a one-off checkout and turning auto top-up off
 * (ADR-253), with subscription:manage.
 */
import { defineTrpcContract } from "@langwatch/module";

import {
  autoTopUpTurnOffInputSchema,
  autoTopUpTurnOffResultSchema,
} from "./credits-auto-top-up.ts";
import {
  creditsBuyInputSchema,
  creditsCheckoutSchema,
  creditsSummaryInputSchema,
  creditsSummarySchema,
} from "./credits.ts";

export const creditsTrpc = defineTrpcContract("credits")
  .query("summary")
  .withInput(creditsSummaryInputSchema)
  .withOutput(creditsSummarySchema)

  .mutation("buy")
  .withInput(creditsBuyInputSchema)
  .withOutput(creditsCheckoutSchema)

  .mutation("turnOffAutoTopUp")
  .withInput(autoTopUpTurnOffInputSchema)
  .withOutput(autoTopUpTurnOffResultSchema)
  .build();
