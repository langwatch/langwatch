/**
 * @vitest-environment jsdom
 * The Credits box, its Add credits dialog, checkout's answer and the Usage card, against a mocked
 * credits binding. Spec: enterprise/modules/billing/specs/credits-screens.feature
 */
import { UiHostServiceProvider } from "@langwatch/browser-host/capabilities";
import { UiFlagsService, type UiFlags } from "@langwatch/browser-host/feature-flag";
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import type {
  CreditPurchaseView,
  CreditsSummary,
  Currency,
  StripeEnvironment,
} from "@langwatch/enterprise-billing-contract";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BillingHostApi,
  BillingHostProvider,
  type BillingHostOrganization,
} from "../../../model/billing-host.ts";
import { CREDITS_POLL_WINDOW_MS } from "../../../model/credits-box.ts";
import { CreditsSection, UsageCreditsSection } from "../credits-section.tsx";

const state = vi.hoisted(() => ({
  summary: undefined as unknown,
  summaryFailed: false,
  refetches: 0,
  buys: [] as unknown[],
  queryOptions: undefined as unknown,
  checkoutUrl: "https://checkout.stripe.test/c/credits",
}));

vi.mock("../../../behavior/billing-api.ts", () => ({
  billingApi: {
    credits: {
      summary: {
        useQuery: (_input: unknown, options: unknown) => {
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
          mutate: (input: unknown, handlers: { onSuccess: (out: { url: string }) => void }) => {
            state.buys.push(input);
            handlers.onSuccess({ url: state.checkoutUrl });
          },
        }),
      },
    },
  },
}));

class TestBillingHost extends BillingHostApi {
  readonly left: string[] = [];
  readonly replaced: string[] = [];
  constructor(private readonly query: Record<string, string> = {}) {
    super();
  }
  organization(): BillingHostOrganization {
    return { id: "org-1", name: "Acme", pricingModel: "SEAT_EVENT" };
  }
  activeTeamId(): string | undefined {
    return undefined;
  }
  canInviteMembers(): boolean {
    return true;
  }
  canReadMonthBreakdown(): boolean {
    return true;
  }
  canReadHeldSeats(): boolean {
    return true;
  }
  routeQuery(): Readonly<Record<string, string | undefined>> {
    return this.query;
  }
  isSaaS(): boolean {
    return true;
  }
  isDeploymentSettled(): boolean {
    return true;
  }
  stripeEnvironment(): StripeEnvironment {
    return "test";
  }
  navigate(): void {}
  replace(to: string): void {
    this.replaced.push(to);
  }
  leaveTo(url: string): void {
    this.left.push(url);
  }
  applicationOrigin(): string {
    return "http://localhost";
  }
  succeeded(): void {}
  failed(): void {}
}

const DAY = 86_400_000;
const NOON_9_DEC_2026 = Date.UTC(2026, 11, 9, 12);

function summaryWith(overrides: Partial<CreditsSummary> = {}): CreditsSummary {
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

function render_({
  flagOn = true,
  canBuy = true,
  currency = "USD",
  query = {},
  usage = false,
}: {
  flagOn?: boolean;
  canBuy?: boolean;
  currency?: Currency;
  query?: Record<string, string>;
  usage?: boolean;
} = {}) {
  const host = new TestBillingHost(query);
  const flags: UiFlags = { flag: ({ name }) => name === "release_strict_credits" && flagOn };
  render(
    usage ? (
      <UsageCreditsSection organizationId="org-1" />
    ) : (
      <CreditsSection
        organizationId="org-1"
        planName="Growth plan"
        currency={currency}
        canBuy={canBuy}
      />
    ),
    {
      wrapper: ({ children }) => (
        <DesignSystemProvider forcedTheme="light">
          <UiHostServiceProvider value={new Map([[UiFlagsService.name, flags]])}>
            <BillingHostProvider value={host}>{children}</BillingHostProvider>
          </UiHostServiceProvider>
        </DesignSystemProvider>
      ),
    },
  );
  return host;
}

function recentPurchase(): CreditPurchaseView {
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
  };
}

type PollQuery = { state: { data: CreditsSummary | undefined } };

/** The summary read's refetchInterval, as the last render handed it to the query. */
function refetchIntervalOf(): (query: PollQuery) => number | false {
  const options = state.queryOptions as { refetchInterval: (query: PollQuery) => number | false };
  return options.refetchInterval;
}

const box = () => screen.getByTestId("credits-box");
const rowText = (testId: string) => within(box()).getByTestId(testId).textContent ?? "";

async function openDialog() {
  fireEvent.click(screen.getByRole("button", { name: "Add credits" }));
  return screen.findByRole("dialog", { name: "Add credits" });
}

beforeEach(() => {
  state.summary = summaryWith();
  state.summaryFailed = false;
  state.refetches = 0;
  state.buys = [];
  state.queryOptions = undefined;
});
afterEach(() => cleanup());

describe("the Credits box on Plan & billing", () => {
  describe("given a free organisation with no credits", () => {
    /** @scenario A free organisation sees a zero balance with Add credits */
    it("shows $0.00 with Add credits, the lag note and the Free plan", () => {
      render_();

      expect(rowText("credits-balance")).toContain("Current balance");
      expect(within(box()).getByTestId("credits-balance-amount").textContent).toBe("$0.00");
      expect(rowText("credits-balance")).toContain("Balance updates may lag recent usage");
      expect(screen.getByRole("button", { name: "Add credits" })).toBeEnabled();
      expect(within(box()).getByTestId("credits-plan-name").textContent).toBe("Free");
    });
  });

  describe("given a Growth organisation billed for its usage", () => {
    /** @scenario A usage-billed organisation reads Pay as you go */
    it("names the plan Pay as you go", () => {
      state.summary = summaryWith({ planLabel: "pay_as_you_go", payer: "monthly_bill" });
      render_();

      expect(within(box()).getByTestId("credits-plan-name").textContent).toBe("Pay as you go");
    });
  });

  describe("given spend from credits this month and credits expiring soon", () => {
    /** @scenario The box shows this month's spend and what expires within 30 days */
    it("shows both amounts", () => {
      state.summary = summaryWith({
        balanceUsd: 24.16,
        payer: "credits",
        spentFromCreditsThisMonthUsd: 0.84,
        expiringIn30DaysUsd: 5,
      });
      render_();

      expect(rowText("credits-spent-this-month")).toContain("$0.84");
      expect(rowText("credits-expiring")).toContain("Credits expiring in the next 30 days");
      expect(rowText("credits-expiring")).toContain("$5.00");
    });
  });

  describe("given $1.50 of credits", () => {
    /** @scenario A balance under $2 is running low */
    it("carries a Running low chip", () => {
      state.summary = summaryWith({ balanceUsd: 1.5, runningLow: true, payer: "credits" });
      render_();

      expect(within(box()).getByTestId("credits-running-low").textContent).toBe("Running low");
    });
  });

  describe("given a member without subscription:manage", () => {
    /** @scenario A member who cannot manage the subscription sees the balance but cannot buy */
    it("shows the balance with Add credits unavailable to them", () => {
      state.summary = summaryWith({ balanceUsd: 25, payer: "credits" });
      render_({ canBuy: false });

      expect(within(box()).getByTestId("credits-balance-amount").textContent).toBe("$25.00");
      expect(screen.getByRole("button", { name: "Add credits" })).toBeDisabled();
      expect(screen.getByTestId("credits-admin-only").textContent).toBe(
        "Only admins and Billing members can add credits.",
      );
    });
  });

  describe("given billing cannot read the credits", () => {
    /** @scenario A credits read that fails is said, not hidden */
    it("says so with Try again in place of the box", () => {
      state.summaryFailed = true;
      render_();

      expect(screen.queryByTestId("credits-box")).toBeNull();
      const banner = screen.getByTestId("credits-unavailable");
      expect(banner.textContent).toContain("Your credits couldn't be loaded.");
      fireEvent.click(within(banner).getByRole("button", { name: "Try again" }));
      expect(state.refetches).toBe(1);
    });
  });

  describe("given release_strict_credits is off", () => {
    /** @scenario With the release flag off there is no Credits box */
    it("shows no Credits box", () => {
      render_({ flagOn: false });

      expect(screen.queryByTestId("credits-box")).toBeNull();
    });
  });

  describe("given a purchase that expired with money left", () => {
    /** @scenario An expired purchase is struck through with what was left unused */
    it("strikes the row through and says what was unused", () => {
      const expired: CreditPurchaseView = {
        id: "p-old",
        amountUsd: 10,
        checkoutSessionId: "cs_old",
        chargedAmountMinor: 1000,
        chargedCurrency: "USD",
        purchasedAt: NOON_9_DEC_2026 - 372 * DAY,
        expiresAt: NOON_9_DEC_2026 - 7 * DAY,
        remainingUsd: 3.4,
        status: "expired",
      };
      state.summary = summaryWith({ purchases: [expired] });
      render_();

      const row = screen.getByTestId("credit-purchase-row");
      expect(row.textContent).toContain("Expired 2 Dec 2026, $3.40 unused");
      expect(within(row).getByText("$3.40 of $10.00 left")).toHaveAttribute("data-struck", "true");
    });
  });
});

describe("the Add credits dialog", () => {
  describe("given a dollar organisation", () => {
    /** @scenario A dollar buyer picks a preset and goes to checkout */
    it("buys $50 in USD and leaves for the checkout it answered", async () => {
      const host = render_();
      const user = userEvent.setup();

      const dialog = await openDialog();
      await user.click(within(dialog).getByText("$50"));
      fireEvent.click(within(dialog).getByRole("button", { name: "Continue to checkout" }));

      expect(state.buys).toEqual([
        { organizationId: "org-1", amountUsd: 50, currency: "USD", returnTo: "billing" },
      ]);
      expect(host.left).toEqual([state.checkoutUrl]);
    });

    /** @scenario The dialog says credits expire after 12 months */
    it("says credits expire 12 months after purchase", async () => {
      render_();

      const dialog = await openDialog();

      expect(dialog.textContent).toContain("Credits expire 12 months after purchase.");
    });
  });

  describe("given a euro organisation", () => {
    /** @scenario A euro buyer sees euro prices for dollar credits */
    it("prices $10 at €8.50 and says what it buys", async () => {
      render_({ currency: "EUR" });

      const dialog = await openDialog();

      expect(within(dialog).getByText("€8.50")).toBeInTheDocument();
      expect(within(dialog).getByTestId("add-credits-rate").textContent).toBe(
        "€8.50 buys $10 of usage.",
      );
    });
  });

  describe.each(["5", "5001"])("when a custom amount of %s is entered", (amount) => {
    /** @scenario A custom amount outside the limits is refused inline */
    it("names the limit inline, starts no checkout and keeps the button enabled", async () => {
      render_();
      const user = userEvent.setup();

      const dialog = await openDialog();
      await user.click(within(dialog).getByText("Custom"));
      await user.type(within(dialog).getByTestId("add-credits-custom"), amount);
      const proceed = within(dialog).getByRole("button", { name: "Continue to checkout" });
      await user.click(proceed);

      expect(within(dialog).getByTestId("add-credits-error").textContent).toMatch(
        /smallest purchase is \$10|largest purchase is \$5,000/,
      );
      expect(state.buys).toEqual([]);
      expect(proceed).toBeEnabled();
    });
  });

  describe("when opened from the Turn on Strict dialog", () => {
    /** @scenario Add credits opened from Data privacy notes that Strict turns on after payment */
    it("opens at once with the Strict note and returns to Data privacy", async () => {
      render_({ query: { credits: "add", from: "data_privacy" } });

      const dialog = await screen.findByRole("dialog", { name: "Add credits" });
      expect(within(dialog).getByTestId("credits-strict-after-payment").textContent).toContain(
        "Strict turns on after payment",
      );
      fireEvent.click(within(dialog).getByRole("button", { name: "Continue to checkout" }));
      expect(state.buys).toEqual([
        { organizationId: "org-1", amountUsd: 25, currency: "USD", returnTo: "data_privacy" },
      ]);
    });
  });
});

describe("coming back from checkout", () => {
  /** @scenario A paid checkout shows a success banner with the new balance */
  it("shows a success banner with the new balance once the purchase is recorded", () => {
    state.summary = summaryWith({
      balanceUsd: 25,
      payer: "credits",
      purchases: [recentPurchase()],
    });
    render_({ query: { credits: "paid" } });

    expect(screen.getByTestId("credits-paid").textContent).toContain("Your balance is $25.00.");
  });

  /** @scenario A paid checkout whose purchase is not recorded yet says credits will appear shortly */
  it("says the credits will appear shortly, with no balance, until the purchase lands", () => {
    state.summary = summaryWith({ balanceUsd: 0 });
    render_({ query: { credits: "paid" } });

    const banner = screen.getByTestId("credits-paid");
    expect(banner.textContent).toContain("Payment received");
    expect(banner.textContent).toContain("Your credits will appear shortly.");
    expect(banner.textContent).not.toContain("$0.00");
    expect(state.queryOptions).toMatchObject({ refetchInterval: expect.any(Function) });
  });

  /** @scenario The credits stop being read again once the purchase lands or the wait ends */
  it("reads again every 2 seconds only until the purchase lands or the wait ends", () => {
    vi.useFakeTimers({ now: NOON_9_DEC_2026 });
    try {
      render_({ query: { credits: "paid", session_id: "cs_new" } });
      const refetchInterval = refetchIntervalOf();
      const unread = { state: { data: undefined } };
      const waiting = { state: { data: summaryWith() } };
      const landed = { state: { data: summaryWith({ purchases: [recentPurchase()] }) } };

      expect(refetchInterval(unread)).toBe(2_000);
      expect(refetchInterval(waiting)).toBe(2_000);
      expect(refetchInterval(landed)).toBe(false);

      act(() => {
        vi.advanceTimersByTime(CREDITS_POLL_WINDOW_MS + 1);
      });

      expect(refetchInterval(waiting)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  /** @scenario A paid checkout waits for its own purchase, never another recent one */
  it("waits for its own checkout's purchase, and finds it when the address is reopened later", () => {
    const other = { ...recentPurchase(), id: "p-other", checkoutSessionId: "cs_other" };
    state.summary = summaryWith({ balanceUsd: 25, payer: "credits", purchases: [other] });
    render_({ query: { credits: "paid", session_id: "cs_new" } });

    expect(screen.getByTestId("credits-paid").textContent).toContain(
      "Your credits will appear shortly.",
    );

    cleanup();
    const mine = { ...recentPurchase(), purchasedAt: Date.now() - 10 * 60_000 };
    state.summary = summaryWith({ balanceUsd: 50, payer: "credits", purchases: [other, mine] });
    render_({ query: { credits: "paid", session_id: "cs_new" } });

    expect(screen.getByTestId("credits-paid").textContent).toContain("Your balance is $50.00.");
  });

  /** @scenario A paid checkout still unconfirmed after the wait says what happens next */
  it("says the credits are not confirmed yet once the wait ends, and that a failure charges nothing", () => {
    vi.useFakeTimers();
    try {
      state.summary = summaryWith({ balanceUsd: 0 });
      render_({ query: { credits: "paid" } });

      act(() => {
        vi.advanceTimersByTime(CREDITS_POLL_WINDOW_MS + 1);
      });

      const banner = screen.getByTestId("credits-paid");
      expect(banner.textContent).toContain("Payment not confirmed yet");
      expect(banner.textContent).toContain("We have not confirmed your credits yet.");
      // A late webhook looks the same as a pending bank payment, so the copy blames neither.
      expect(banner.textContent).not.toContain("bank is still confirming");
      expect(banner.textContent).toContain(
        "If it fails, no credits are added and nothing is charged.",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not poll the summary when the page did not come back from a paid checkout", () => {
    render_({ query: { credits: "cancelled" } });

    expect(state.queryOptions).not.toHaveProperty("refetchInterval", expect.any(Function));
  });

  /** @scenario A cancelled checkout says nothing was charged */
  it("says nothing was charged after a cancelled checkout", () => {
    render_({ query: { credits: "cancelled" } });

    expect(screen.getByTestId("credits-cancelled").textContent).toContain(
      "Checkout cancelled. Nothing was charged.",
    );
  });
});

describe("the Usage page's credits card", () => {
  /** @scenario The Usage page shows a Paid from credits card */
  it("shows what credits paid this month and the balance", () => {
    state.summary = summaryWith({
      balanceUsd: 24.16,
      payer: "credits",
      spentFromCreditsThisMonthUsd: 0.84,
    });
    render_({ usage: true });

    expect(screen.getByTestId("usage-credits-card").textContent).toContain("Paid from credits");
    expect(screen.getByTestId("usage-credits-spent").textContent).toBe("$0.84");
    expect(screen.getByTestId("usage-credits-balance").textContent).toBe("$24.16");
  });
});
