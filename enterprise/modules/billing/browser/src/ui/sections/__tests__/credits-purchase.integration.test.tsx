/**
 * @vitest-environment jsdom
 * The Add credits dialog and what the page says on coming back from checkout, against a mocked
 * credits binding.
 * Spec: enterprise/modules/billing/specs/credits-screens.feature
 */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CREDITS_POLL_WINDOW_MS } from "../../../model/credits-box.ts";
import { openDialog, render_ } from "./credits-section.render.tsx";
import {
  NOON_9_DEC_2026,
  recentPurchase,
  refetchIntervalOf,
  resetCreditsState,
  state,
  summaryWith,
} from "./credits-section.state.ts";

vi.mock("../../../behavior/billing-api.ts", async () => {
  const setup = await import("./credits-section.state.ts");
  return setup.creditsBillingApiMock();
});

beforeEach(() => resetCreditsState());
afterEach(() => cleanup());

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
    it("prices the presets at €10, €25, €50 and €100 and says what they buy", async () => {
      render_({ currency: "EUR" });

      const dialog = await openDialog();

      for (const preset of ["€10", "€25", "€50", "€100"]) {
        expect(within(dialog).getByText(preset)).toBeInTheDocument();
      }
      expect(within(dialog).getByTestId("add-credits-total").textContent).toContain(
        "€25.00 excl. VAT",
      );
      expect(within(dialog).getByTestId("add-credits-rate").textContent).toBe(
        "€10 buys $10 of usage.",
      );
    });

    /** @scenario A euro buyer types a custom amount in euros */
    it("takes €30 typed in euros and buys $30 of credits", async () => {
      render_({ currency: "EUR" });
      const user = userEvent.setup();

      const dialog = await openDialog();
      await user.click(within(dialog).getByText("Custom"));
      expect(within(dialog).getByText("Amount in euros")).toBeInTheDocument();
      await user.type(within(dialog).getByTestId("add-credits-custom"), "€30");
      fireEvent.click(within(dialog).getByRole("button", { name: "Continue to checkout" }));

      expect(within(dialog).getByTestId("add-credits-total").textContent).toContain("€30.00");
      expect(state.buys).toEqual([
        { organizationId: "org-1", amountUsd: 30, currency: "EUR", returnTo: "billing" },
      ]);
    });

    it("names the euro limit when a custom amount is too small", async () => {
      render_({ currency: "EUR" });
      const user = userEvent.setup();

      const dialog = await openDialog();
      await user.click(within(dialog).getByText("Custom"));
      await user.type(within(dialog).getByTestId("add-credits-custom"), "5");
      await user.click(within(dialog).getByRole("button", { name: "Continue to checkout" }));

      expect(within(dialog).getByTestId("add-credits-error").textContent).toBe(
        "The smallest purchase is €10.",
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
