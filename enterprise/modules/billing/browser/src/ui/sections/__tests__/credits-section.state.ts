/**
 * The credits binding the credits screens' tests mock, and the summaries they hand it. Imported by
 * each test's vi.mock factory, so it imports no component.
 */
import type {
  AutoTopUpView,
  CreditPurchaseView,
  CreditsSummary,
} from "@langwatch/enterprise-billing-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

export const state = {
  summary: undefined as CreditsSummary | undefined,
  summaryFailed: false,
  refetches: 0,
  buys: [] as unknown[],
  turnOffs: [] as unknown[],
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
  turnOffAutoTopUp: {
    useMutation: () => {
      isPending: boolean;
      mutate: (input: unknown, handlers: { onSuccess: (out: { status: "off" }) => void }) => void;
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
      turnOffAutoTopUp: {
        useMutation: () => ({
          isPending: false,
          mutate: (input, handlers) => {
            state.turnOffs.push(input);
            handlers.onSuccess({ status: "off" });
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
  state.turnOffs = [];
  state.queryOptions = undefined;
}

export const DAY = 86_400_000;
export const NOON_9_DEC_2026 = Date.UTC(2026, 11, 9, 12);

/** No agreement yet; `offered` follows the release flag. */
export function autoTopUpWith(overrides: Partial<AutoTopUpView> = {}): AutoTopUpView {
  return {
    offered: false,
    status: "never",
    amountUsd: null,
    charge: null,
    thresholdUsd: null,
    monthlyLimitUsd: null,
    chargedThisMonthUsd: 0,
    limitReached: false,
    limitResetsAt: null,
    card: null,
    endReason: null,
    endedAt: null,
    confirmUrl: null,
    ...overrides,
  };
}

/** On for $25 below $5, a $100 limit, $25 charged this month, Visa ending 4242. */
export function autoTopUpOn(overrides: Partial<AutoTopUpView> = {}): AutoTopUpView {
  return autoTopUpWith({
    offered: true,
    status: "on",
    amountUsd: 25,
    charge: { currency: "USD", amountMinor: 2500 },
    thresholdUsd: 5,
    monthlyLimitUsd: 100,
    chargedThisMonthUsd: 25,
    card: { brand: "visa", last4: "4242" },
    ...overrides,
  });
}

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
    autoTopUp: autoTopUpWith(),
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
    source: "purchase",
  };
}

export type PollQuery = { state: { data: CreditsSummary | undefined } };

/** The summary read's refetchInterval, as the last render handed it to the query. */
export function refetchIntervalOf(): (query: PollQuery) => number | false {
  const options = state.queryOptions as { refetchInterval: (query: PollQuery) => number | false };
  return options.refetchInterval;
}
