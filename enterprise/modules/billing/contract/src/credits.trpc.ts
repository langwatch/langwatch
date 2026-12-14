// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * The `credits.*` procedures, declared once (ADR-250): the Credits box's summary, read with
 * organization:view, and buying credits through a one-off checkout, with subscription:manage.
 */
import { defineTrpcContract } from "@langwatch/module";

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
  .build();
