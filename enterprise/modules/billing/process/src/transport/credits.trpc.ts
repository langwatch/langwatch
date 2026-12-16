// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * The server half of `credits.*` (ADR-250). Reading the Credits box takes `organization:view`
 * (every member sees the balance); buying credits and turning auto top-up off take
 * `subscription:manage`, which administrators and the Billing role hold (ADR-253 decision 10).
 */
import {
  callerAddressContext,
  defineTrpcRouter,
  type TrpcRouterDeclaration,
} from "@langwatch/api/trpc";
import {
  type AutoTopUpRequest,
  type AutoTopUpTurnOffResult,
  creditsTrpc,
  type CreditReturnTo,
  type CreditsCheckout,
  type CreditsSummary,
  type Currency,
  type CurrencyRequest,
} from "@langwatch/enterprise-billing-contract";
import { moduleApi } from "@langwatch/module";

import { currencyRequestHeadersContext } from "./currency.trpc.ts";
import { billingCallerEmailContext } from "./subscription.trpc.ts";

/** What this surface asks of the application. */
export interface BillingCreditsApi {
  /** The Credits box; `request` decides the currency where no Growth plan names one. */
  creditsSummary(input: {
    organizationId: string;
    request?: CurrencyRequest;
  }): Promise<CreditsSummary>;
  /** Opens the one-off checkout; refused by name below $10, above $5,000 or while unavailable. */
  buyCredits(input: {
    organizationId: string;
    amountUsd: number;
    currency?: Currency;
    returnTo?: CreditReturnTo;
    /** The caller's own address, recorded on a provider customer created for this checkout. */
    customerEmail: string | null;
    purchasedByUserId?: string;
    /** Ticked: the card is saved and auto top-up turns on once paid (ADR-253). */
    autoTopUp?: AutoTopUpRequest;
  }): Promise<CreditsCheckout>;
  /** Turns auto top-up off: the card detached, a waiting invoice voided. */
  turnOffAutoTopUp(input: {
    organizationId: string;
    byUserId: string | null;
  }): Promise<AutoTopUpTurnOffResult>;
}

export const BillingCreditsApi = moduleApi<BillingCreditsApi>()("billing");

export const creditsTrpcTransport: TrpcRouterDeclaration<BillingCreditsApi, typeof creditsTrpc> =
  defineTrpcRouter(BillingCreditsApi, creditsTrpc)
    .procedure("summary")
    .withMiddlewareContext(currencyRequestHeadersContext, callerAddressContext)
    .withPermission("organization:view")
    // The balance, who pays, and the purchases, for every member's Credits box.
    .handle(({ app, input }, headers, callerAddress) =>
      app.creditsSummary({
        organizationId: input.organizationId,
        request: headers === null ? { callerAddress } : { headers, callerAddress },
      }),
    )

    .procedure("buy")
    .withMiddlewareContext(billingCallerEmailContext)
    .withPermission("subscription:manage")
    // A one-off checkout for prepaid credits; its paid webhook records the purchase.
    .handle(({ app, input, actor }, email) =>
      app.buyCredits({
        organizationId: input.organizationId,
        amountUsd: input.amountUsd,
        ...(input.currency === undefined ? {} : { currency: input.currency }),
        ...(input.returnTo === undefined ? {} : { returnTo: input.returnTo }),
        customerEmail: email,
        ...(actor.type === "user" ? { purchasedByUserId: actor.id } : {}),
        ...(input.autoTopUp === undefined ? {} : { autoTopUp: input.autoTopUp }),
      }),
    )

    .procedure("turnOffAutoTopUp")
    .withPermission("subscription:manage")
    // One click; the card is detached and an invoice waiting for the cardholder is voided.
    .handle(({ app, input, actor }) =>
      app.turnOffAutoTopUp({
        organizationId: input.organizationId,
        byUserId: actor.type === "user" ? actor.id : null,
      }),
    )
    .build();
