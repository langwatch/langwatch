/**
 * The server half of `currency.*`. Detection is the application's rule: CDN country header, then
 * a geo-IP lookup, then the default; SaaS-only. The billed currency takes `organization:view`.
 */
import {
  callerAddressContext,
  defineMiddlewareContext,
  defineTrpcRouter,
  type TrpcRouterDeclaration,
} from "@langwatch/api/trpc";
import {
  currencyTrpc,
  currencyRequestHeadersSchema,
  type Currency,
  type CurrencyRequest,
  type DetectedCurrency,
} from "@langwatch/enterprise-billing-contract";
import { moduleApi } from "@langwatch/module";

/** The currency question this surface asks of the application. */
export interface BillingCurrencyApi {
  /** The reader's currency, and the country it was decided from. */
  detectCurrency(request: CurrencyRequest): DetectedCurrency;
  /** The currency the organization is billed in; null when nothing fixes one. */
  billedCurrency(input: { organizationId: string }): Promise<{ currency: Currency | null }>;
}

export const BillingCurrencyApi = moduleApi<BillingCurrencyApi>()("billing");

/**
 * The headers this request arrived with, as the PROCESS reads them off its own
 * transport. Null on a mount that has no request, which the application already
 * answers for by falling back to the default currency.
 */
export const currencyRequestHeadersContext = defineMiddlewareContext(
  "currencyRequestHeaders",
  currencyRequestHeadersSchema,
);

/**
 * Nothing to check: a currency catalog is public reference data and the answer
 * is identical for every signed-in caller in the same place.
 */
const PUBLIC_REFERENCE_DATA =
  "answers which of the two currencies a reader's prices are shown in; public reference data, " +
  "no scope id and no tenant read";

export const currencyTrpcTransport: TrpcRouterDeclaration<BillingCurrencyApi, typeof currencyTrpc> =
  defineTrpcRouter(BillingCurrencyApi, currencyTrpc)
    .procedure("detectCurrency")
    .withMiddlewareContext(currencyRequestHeadersContext, callerAddressContext)
    .noPermission({ reason: PUBLIC_REFERENCE_DATA })
    .handle(({ app }, headers, callerAddress) =>
      app.detectCurrency(headers === null ? { callerAddress } : { headers, callerAddress }),
    )

    .procedure("billedCurrency")
    .withPermission("organization:view")
    // What the organization's prices are quoted in on pages outside Plan & billing.
    .handle(({ app, input }) => app.billedCurrency({ organizationId: input.organizationId }))
    .build();
