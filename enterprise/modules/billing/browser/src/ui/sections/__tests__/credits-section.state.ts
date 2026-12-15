/**
 * The credits binding the credits screens' tests mock, and the summaries they hand it. Imported by
 * each test's vi.mock factory, so it imports no component.
 */
import type { CreditPurchaseView, CreditsSummary } from "@langwatch/enterprise-billing-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

export const state = {
  summary: undefined as CreditsSummary | undefined,
  summaryFailed: false,
  refetches: 0,
  buys: [] as unknown[],
  queryOptions: undefined as unknown,
  checkoutUrl: "https://checkout.stripe.test/c/credits",
};

type SummaryRead = {
  data: CreditsSummary | undefined;
  isLoading: boolean;
  isError: boolean;
  refetch: () => Promise<void>;
};

type CreditsHooks = {
  summary: { useQuery: (input: unknown, options: unknown) => SummaryRead };
  buy: {
    useMutation: () => {
      isPending: boolean;
      mutate: (input: unknown, handlers: { onSuccess: (out: { url: string }) => void }) => void;
    };
  };
};

export function creditsBillingApiMock() {
  const credits = createApiFixture<CreditsHooks>(
    {
      summary: {
        useQuery: (_input, options) => {
          state.queryOptions = options;
          return {
            data: state.summaryFailed ? undefined : state.summary,
            isLoading: false,
            isError: state.summaryFailed,
            refetch: async () => {
              state.refetches += 1;
            },
          };
        },
      },
      buy: {
        useMutation: () => ({
          isPending: false,
          mutate: (input, handlers) => {
            state.buys.push(input);
            handlers.onSuccess({ url: state.checkoutUrl });
          },
        }),
      },
    },
    "billingApi.credits",
  );
  return { billingApi: createApiFixture<{ credits: CreditsHooks }>({ credits }, "billingApi") };
}

export function resetCreditsState(): void {
  state.summary = summaryWith();
  state.summaryFailed = false;
  state.refetches = 0;
  state.buys = [];
  state.queryOptions = undefined;
}

export const DAY = 86_400_000;
export const NOON_9_DEC_2026 = Date.UTC(2026, 11, 9, 12);

export function summaryWith(overrides: Partial<CreditsSummary> = {}): CreditsSummary {
  return {
    available: true,
    balanceUsd: 0,
    runningLow: false,
    payer: "none",
    planLabel: "free",
    currency: "USD",
    spentFromCreditsThisMonthUsd: 0,
    expiringIn30DaysUsd: 0,
    purchases: [],
    ...overrides,
  };
}

export function recentPurchase(): CreditPurchaseView {
  const purchasedAt = Date.now();
  return {
    id: "p-new",
    amountUsd: 25,
    chargedAmountMinor: 2500,
    chargedCurrency: "USD",
    purchasedAt,
    expiresAt: purchasedAt + 365 * DAY,
    remainingUsd: 25,
    status: "active",
    checkoutSessionId: "cs_new",
    paysStrict: true,
  };
}

export type PollQuery = { state: { data: CreditsSummary | undefined } };

/** The summary read's refetchInterval, as the last render handed it to the query. */
export function refetchIntervalOf(): (query: PollQuery) => number | false {
  const options = state.queryOptions as { refetchInterval: (query: PollQuery) => number | false };
  return options.refetchInterval;
}
