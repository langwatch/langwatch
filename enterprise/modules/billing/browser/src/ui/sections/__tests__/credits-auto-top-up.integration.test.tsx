/**
 * @vitest-environment jsdom
 * Auto top-up in the Add credits dialog and on the Credits box (ADR-253), against a mocked
 * credits binding.
 * Spec: enterprise/modules/billing/specs/credits-screens.feature and credits-auto-top-up.feature
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { box, openDialog, render_, rowText } from "./credits-section.render.tsx";
import {
  autoTopUpOn,
  autoTopUpWith,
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

const offered = () => summaryWith({ autoTopUp: autoTopUpWith({ offered: true }) });
const tickBox = (dialog: HTMLElement) =>
  within(dialog).getByRole("checkbox", { name: "Auto top-up" });
const threshold = (dialog: HTMLElement) =>
  within(dialog).getByTestId("add-credits-auto-top-up-threshold") as HTMLInputElement;
const limit = (dialog: HTMLElement) =>
  within(dialog).getByTestId("add-credits-auto-top-up-limit") as HTMLInputElement;
const proceed = (dialog: HTMLElement) =>
  within(dialog).getByRole("button", { name: "Continue to checkout" });

describe("the Add credits dialog with auto top-up offered", () => {
  /** @scenario "The box is unticked and prefilled" */
  it("opens unticked, and ticked shows $5 and a $100 limit for $25", async () => {
    state.summary = offered();
    render_();
    const user = userEvent.setup();

    const dialog = await openDialog();
    expect(tickBox(dialog)).not.toBeChecked();
    expect(within(dialog).queryByTestId("add-credits-auto-top-up-threshold")).toBeNull();

    await user.click(tickBox(dialog));

    expect(tickBox(dialog)).toBeChecked();
    expect(threshold(dialog).value).toBe("5");
    expect(limit(dialog).value).toBe("100");
  });

  /** @scenario "The monthly limit is prefilled at twice a large amount" */
  it("prefills a $500 limit for a custom $250", async () => {
    state.summary = offered();
    render_();
    const user = userEvent.setup();

    const dialog = await openDialog();
    await user.click(tickBox(dialog));
    await user.click(within(dialog).getByText("Custom"));
    await user.type(within(dialog).getByTestId("add-credits-custom"), "250");

    expect(limit(dialog).value).toBe("500");
  });

  /** @scenario "Ticking Auto top-up shows its terms once, above Continue to checkout" */
  it("shows the terms once above the button, a short threshold label and a plain total", async () => {
    state.summary = offered();
    render_();
    const user = userEvent.setup();

    const dialog = await openDialog();
    expect(within(dialog).getByTestId("add-credits-total").textContent).toContain(
      "Adds $25.00 of credits, charged $25.00 + VAT once, receipt by email.",
    );
    await user.click(tickBox(dialog));

    const terms =
      "Auto top-up: when your balance falls below $5, LangWatch charges the card you pay with $25 + VAT for $25 of credits, up to $100 of credits a month (UTC).";
    expect(within(dialog).getAllByText(/^Auto top-up: when/)).toHaveLength(1);
    expect(within(dialog).getByTestId("add-credits-terms-above-pay").textContent).toContain(terms);
    expect(within(dialog).getByText("Top up below")).toBeVisible();
    expect(within(dialog).getByText("Monthly limit")).toBeVisible();
    const total = within(dialog).getByTestId("add-credits-total").textContent;
    expect(total).toContain("Adds $25.00 of credits, charged $25.00 + VAT now, receipt by email.");
    expect(total).not.toContain("auto top-up");
  });

  /** @scenario "Continuing with Auto top-up ticked buys with its threshold and limit" */
  it("buys $25 with a $5 threshold and a $100 monthly limit", async () => {
    state.summary = offered();
    render_();
    const user = userEvent.setup();

    const dialog = await openDialog();
    await user.click(tickBox(dialog));
    await user.click(proceed(dialog));

    expect(state.buys).toEqual([
      {
        organizationId: "org-1",
        amountUsd: 25,
        currency: "USD",
        returnTo: "billing",
        autoTopUp: { thresholdUsd: 5, monthlyLimitUsd: 100 },
      },
    ]);
  });

  /** @scenario "Continuing with Auto top-up unticked buys without it" */
  it("buys without auto top-up when the box stays unticked", async () => {
    state.summary = offered();
    render_();

    const dialog = await openDialog();
    fireEvent.click(proceed(dialog));

    expect(state.buys).toHaveLength(1);
    expect(state.buys[0]).not.toHaveProperty("autoTopUp");
  });

  /** @scenario "The monthly limit follows the amount until it is edited" */
  it("re-prefills the limit with the amount until the buyer types one", async () => {
    state.summary = offered();
    render_();
    const user = userEvent.setup();

    const dialog = await openDialog();
    await user.click(tickBox(dialog));
    await user.click(within(dialog).getByText("$100"));
    expect(limit(dialog).value).toBe("200");

    await user.clear(limit(dialog));
    await user.type(limit(dialog), "300");
    await user.click(within(dialog).getByText("$50"));

    expect(limit(dialog).value).toBe("300");
  });

  /** @scenario "A threshold or monthly limit out of range is refused inline" */
  it("names the threshold's range inline, starts no checkout and keeps the button enabled", async () => {
    state.summary = offered();
    render_();
    const user = userEvent.setup();

    const dialog = await openDialog();
    await user.click(tickBox(dialog));
    await user.clear(threshold(dialog));
    await user.type(threshold(dialog), "30");
    await user.click(proceed(dialog));

    expect(within(dialog).getByTestId("add-credits-auto-top-up-threshold-error").textContent).toBe(
      "Enter an amount from $5 up to $25.",
    );
    expect(state.buys).toEqual([]);
    expect(proceed(dialog)).toBeEnabled();
  });

  /** @scenario "A euro buyer's auto top-up terms show the charge in euros" */
  it("says the card is charged €21.25 + VAT for $25 of credits", async () => {
    state.summary = summaryWith({ currency: "EUR", autoTopUp: autoTopUpWith({ offered: true }) });
    render_({ currency: "EUR" });
    const user = userEvent.setup();

    const dialog = await openDialog();
    await user.click(tickBox(dialog));

    expect(within(dialog).getByTestId("add-credits-terms-above-pay").textContent).toContain(
      "charges the card you pay with €21.25 + VAT for $25 of credits",
    );
    expect(within(dialog).getByTestId("add-credits-total").textContent).toContain(
      "Adds $25.00 of credits, charged €21.25 + VAT now",
    );
  });
});

describe("auto top-up on the Credits box", () => {
  /** @scenario "Auto top-up is not mentioned while it is not offered" */
  it("has no row and no box in the dialog when not offered and never on", async () => {
    render_();

    expect(within(box()).queryByTestId("credits-auto-top-up")).toBeNull();
    const dialog = await openDialog();
    expect(within(dialog).queryByRole("checkbox", { name: "Auto top-up" })).toBeNull();
  });

  /** @scenario "Auto top-up that is off says how to turn it on" */
  it("reads Off with how to turn it on", () => {
    state.summary = offered();
    render_();

    expect(within(box()).getByTestId("credits-auto-top-up-state").textContent).toBe("Off");
    expect(rowText("credits-auto-top-up")).toContain(
      "Tick Auto top-up when you add credits to turn it on.",
    );
  });

  /** @scenario "The Credits box shows the auto top-up and its state" */
  it("shows it on with the card, threshold, limit and this month, and tags the purchase", () => {
    state.summary = summaryWith({
      balanceUsd: 27,
      payer: "credits",
      autoTopUp: autoTopUpOn(),
      purchases: [
        {
          id: "p-auto",
          amountUsd: 25,
          chargedAmountMinor: 2500,
          chargedCurrency: "USD",
          purchasedAt: Date.UTC(2026, 11, 9, 12),
          expiresAt: Date.UTC(2027, 11, 9, 12),
          remainingUsd: 25,
          status: "active",
          checkoutSessionId: "in_auto",
          source: "auto_top_up",
        },
      ],
    });
    render_();

    expect(within(box()).getByTestId("credits-auto-top-up-state").textContent).toBe("On");
    expect(rowText("credits-auto-top-up")).toContain(
      "Below $5, adds $25 of credits (charged $25 + VAT) · up to $100 a month · $25 used this month · Visa ending 4242",
    );
    expect(
      within(screen.getByTestId("credit-purchase-row")).getByText("Auto top-up"),
    ).toBeVisible();
  });

  /** @scenario "A euro organisation's Auto top-up row says what its credits are charged" */
  it("says $25 of credits are charged €21.25 + VAT", () => {
    state.summary = summaryWith({
      currency: "EUR",
      autoTopUp: autoTopUpOn({
        charge: { currency: "EUR", amountMinor: 2125 },
        chargedThisMonthUsd: 0,
      }),
    });
    render_({ currency: "EUR" });

    expect(rowText("credits-auto-top-up")).toContain(
      "Below $5, adds $25 of credits (charged €21.25 + VAT) · up to $100 a month · $0 used this month · Visa ending 4242",
    );
  });

  /** @scenario "Running low is not shown while auto top-up is on" */
  it("hides Running low while auto top-up is on", () => {
    state.summary = summaryWith({ balanceUsd: 1.5, runningLow: true, autoTopUp: autoTopUpOn() });
    render_();

    expect(within(box()).queryByTestId("credits-running-low")).toBeNull();
  });

  /** @scenario "The Credits box shows a paused auto top-up with its pay link" */
  it("asks to confirm the paused top-up with a link to the invoice in a new tab", () => {
    state.summary = summaryWith({
      autoTopUp: autoTopUpOn({ status: "paused", confirmUrl: "https://invoice.stripe.test/i/1" }),
    });
    render_();

    const banner = screen.getByTestId("credits-auto-top-up-banner");
    expect(banner.textContent).toContain(
      "Your bank asks you to confirm a $25 plus tax top-up. Auto top-up is paused until then.",
    );
    const link = within(banner).getByRole("link", { name: "Confirm payment" });
    expect(link).toHaveAttribute("href", "https://invoice.stripe.test/i/1");
    expect(link).toHaveAttribute("target", "_blank");
  });

  /** @scenario "A declined card says auto top-up is off and how to turn it on again" */
  it("says the card was declined in an error banner", () => {
    state.summary = summaryWith({
      autoTopUp: autoTopUpOn({ status: "off", endReason: "declined", endedAt: Date.now() }),
    });
    render_();

    expect(screen.getByTestId("credits-auto-top-up-banner").textContent).toContain(
      "Auto top-up is off: the card was declined. Add credits with Auto top-up ticked to turn it on again.",
    );
    expect(screen.getByRole("alert")).toBe(screen.getByTestId("credits-auto-top-up-banner"));
  });

  /** @scenario "A reached monthly limit says when top-ups resume" */
  it("says the limit is reached and top-ups resume on the 1st, UTC, as the read says", () => {
    // Shown after the 1st, a December read still names the day its own limit frees up.
    vi.useFakeTimers({ now: Date.UTC(2027, 0, 2, 9), toFake: ["Date"] });
    try {
      state.summary = summaryWith({
        autoTopUp: autoTopUpOn({ limitReached: true, limitResetsAt: Date.UTC(2027, 0, 1) }),
      });
      render_();

      expect(screen.getByTestId("credits-auto-top-up-banner").textContent).toContain(
        "This month's auto top-up limit is reached; top-ups resume on 1 January (UTC).",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  /** @scenario "An admin turns auto top-up off from the Credits box" */
  it("asks first, then turns it off and reads the credits again", async () => {
    state.summary = summaryWith({ autoTopUp: autoTopUpOn() });
    render_();
    const user = userEvent.setup();

    await user.click(within(box()).getByRole("button", { name: "Turn off" }));
    const cancelled = await screen.findByRole("dialog", { name: "Turn off auto top-up?" });
    await user.click(within(cancelled).getByRole("button", { name: "Cancel" }));
    expect(state.turnOffs).toEqual([]);

    await user.click(within(box()).getByRole("button", { name: "Turn off" }));
    const confirm = await screen.findByRole("dialog", { name: "Turn off auto top-up?" });
    await user.click(within(confirm).getByRole("button", { name: "Turn off" }));

    expect(state.turnOffs).toEqual([{ organizationId: "org-1" }]);
    expect(state.refetches).toBe(1);
  });

  /** @scenario "A member without subscription:manage sees auto top-up but cannot turn it off" */
  it("shows a member the paused row and banner with no Turn off and no link", () => {
    state.summary = summaryWith({
      autoTopUp: autoTopUpOn({ status: "paused", confirmUrl: "https://invoice.stripe.test/i/1" }),
    });
    render_({ canBuy: false });

    expect(within(box()).getByTestId("credits-auto-top-up-state").textContent).toBe("Paused");
    expect(screen.getByTestId("credits-auto-top-up-banner")).toBeInTheDocument();
    expect(within(box()).queryByRole("button", { name: "Turn off" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Confirm payment" })).toBeNull();
  });
});
