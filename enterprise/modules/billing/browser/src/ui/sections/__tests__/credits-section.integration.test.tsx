/**
 * @vitest-environment jsdom
 * The Credits box on Plan & billing and the Usage page's credits card, against a mocked credits
 * binding.
 * Spec: enterprise/modules/billing/specs/credits-screens.feature
 */
import "@testing-library/jest-dom/vitest";
import type { CreditPurchaseView } from "@langwatch/enterprise-billing-contract";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { box, render_, rowText } from "./credits-section.render.tsx";
import {
  DAY,
  NOON_9_DEC_2026,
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

  describe("given release_strict_credits and release_model_credits are off", () => {
    /** @scenario With both release flags off there is no Credits box */
    it("shows no Credits box", () => {
      render_({ flagOn: false, modelFlagOn: false });

      expect(screen.queryByTestId("credits-box")).toBeNull();
    });
  });

  describe("given only release_model_credits is on", () => {
    /** @scenario With only release_model_credits on the Credits box shows */
    it("shows the Credits box with Add credits", () => {
      render_({ flagOn: false, modelFlagOn: true });

      expect(box()).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Add credits" })).toBeEnabled();
    });
  });

  describe("given which credits release flags are on", () => {
    /** @scenario "The box promises only what released credits pay for" */
    it.each([
      [true, false, "Prepaid credits pay for Strict PII checks first."],
      [false, true, "Prepaid credits pay for LangWatch models API calls first."],
      [
        true,
        true,
        "Prepaid credits pay for Strict PII checks and LangWatch models API calls first.",
      ],
    ])("with Strict %s and model calls %s says %s", (flagOn, modelFlagOn, promise) => {
      render_({ flagOn, modelFlagOn });

      expect(within(box()).getByTestId("credits-promise").textContent).toContain(promise);
    });
  });

  describe("given a purchase made while only release_model_credits was on", () => {
    /** @scenario "A purchase that never pays for Strict checks says so" */
    it("says on its row that it pays for API calls only", () => {
      const modelOnly: CreditPurchaseView = {
        id: "p-models",
        amountUsd: 10,
        checkoutSessionId: "cs_models",
        chargedAmountMinor: 1000,
        chargedCurrency: "USD",
        purchasedAt: NOON_9_DEC_2026 - 7 * DAY,
        expiresAt: NOON_9_DEC_2026 + 358 * DAY,
        remainingUsd: 10,
        status: "active",
        paysStrict: false,
      };
      state.summary = summaryWith({ purchases: [modelOnly] });
      render_({ flagOn: true, modelFlagOn: true });

      expect(screen.getByTestId("credit-purchase-row").textContent).toContain(
        "Pays for LangWatch models API calls only",
      );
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
        paysStrict: true,
      };
      state.summary = summaryWith({ purchases: [expired] });
      render_();

      const row = screen.getByTestId("credit-purchase-row");
      expect(row.textContent).toContain("Expired 2 Dec 2026, $3.40 unused");
      expect(within(row).getByText("$3.40 of $10.00 left")).toHaveAttribute("data-struck", "true");
    });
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
