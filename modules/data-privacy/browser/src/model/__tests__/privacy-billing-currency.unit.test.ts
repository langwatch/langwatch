/**
 * The currency Strict's price is quoted in: the subscription's, read off its Growth plan type.
 * Spec: modules/data-privacy/specs/pii-redaction-level-picker.feature
 */

import { describe, expect, it } from "vitest";

import {
  billingCurrencyOf as currencyOf,
  mayReadSubscriptionPlan,
} from "../privacy-billing-currency.ts";

type Input = Parameters<typeof currencyOf>[0];

/** The reading with billing not asked, unless a case says what it answered. */
const billingCurrencyOf = ({
  billed = { isLoading: true, data: undefined },
  ...input
}: Omit<Input, "billed"> & Partial<Pick<Input, "billed">>) => currencyOf({ ...input, billed });

const answered = (type: string) => ({ isLoading: false, isError: false, data: { type } });

describe("mayReadSubscriptionPlan()", () => {
  const reader = { isSaaS: true, organizationId: "org-1", canViewOrganization: true };

  describe("when a reader who may view the organization opens the page on Cloud", () => {
    /** @scenario "The page reads the subscription's plan only on Cloud, for a reader allowed to" */
    it("reads the plan", () => {
      expect(mayReadSubscriptionPlan(reader)).toBe(true);
    });
  });

  describe("when the deployment is self-hosted, no organization is in scope, or the reader may not view it", () => {
    /** @scenario "The page reads the subscription's plan only on Cloud, for a reader allowed to" */
    it.each([
      ["self-hosted", { ...reader, isSaaS: false }],
      ["no organization", { ...reader, organizationId: undefined }],
      ["no organization:view", { ...reader, canViewOrganization: false }],
    ])("does not read it: %s", (_case, input) => {
      expect(mayReadSubscriptionPlan(input)).toBe(false);
    });
  });
});

describe("billingCurrencyOf()", () => {
  describe("when the plan's first read is still in flight", () => {
    /** @scenario "Before the price is read the page still offers the level picker, quoting no price" */
    it("answers loading, so no currency is quoted and no failure shown", () => {
      const plan = { isLoading: true, isError: false, data: undefined };
      expect(billingCurrencyOf({ mayRead: true, plan })).toBe("loading");
    });
  });

  describe("when no plan has answered: the read failed or came back empty", () => {
    /** @scenario "The price currency is the subscription's, read from its Growth plan" */
    it.each([
      ["failed", { isLoading: false, isError: true, data: undefined }],
      ["empty", { isLoading: false, isError: false, data: undefined }],
    ])("answers unknown when %s, so no currency is quoted", (_case, plan) => {
      expect(billingCurrencyOf({ mayRead: true, plan })).toBe("unknown");
    });
  });

  describe("when a refresh fails after the plan answered in euros", () => {
    /** @scenario "The price currency is the subscription's, read from its Growth plan" */
    it("keeps the last answer's currency", () => {
      const plan = { isLoading: false, isError: true, data: { type: "GROWTH_SEAT_EUR_MONTHLY" } };
      expect(billingCurrencyOf({ mayRead: true, plan })).toBe("EUR");
    });
  });

  describe("when the active plan is a euro Growth seat plan", () => {
    /** @scenario "The price currency is the subscription's, read from its Growth plan" */
    it.each(["GROWTH_SEAT_EUR_MONTHLY", "GROWTH_SEAT_EUR_ANNUAL"])("quotes euros on %s", (type) => {
      expect(billingCurrencyOf({ mayRead: true, plan: answered(type) })).toBe("EUR");
    });
  });

  describe("when the plan names no currency", () => {
    /** @scenario "The price currency of a legacy or Enterprise plan is the one it is billed in" */
    it.each([
      ["ACCELERATE", "EUR"],
      ["ENTERPRISE", "EUR"],
      ["ACCELERATE", "USD"],
      ["ENTERPRISE", "USD"],
    ] as const)("quotes %s in %s, as billing answers", (type, currency) => {
      expect(
        billingCurrencyOf({ mayRead: true, plan: answered(type), billed: { data: { currency } } }),
      ).toBe(currency);
    });

    /** @scenario "The price currency of a legacy or Enterprise plan is the one it is billed in" */
    it("quotes dollars when billing knows none, and nothing while or after billing cannot say", () => {
      const plan = answered("ENTERPRISE");
      const reading = (billed: Input["billed"]) =>
        billingCurrencyOf({ mayRead: true, plan, billed });
      expect(reading({ data: { currency: null } })).toBe("USD");
      expect(reading({ isLoading: true, data: undefined })).toBe("loading");
      expect(reading({ isLoading: false, data: undefined })).toBe("unknown");
    });
  });

  describe("when the plan is in dollars, another plan, or one the reader may not read", () => {
    /** @scenario "The price currency is the subscription's, read from its Growth plan" */
    it("quotes dollars", () => {
      expect(billingCurrencyOf({ mayRead: true, plan: answered("GROWTH_SEAT_USD_MONTHLY") })).toBe(
        "USD",
      );
      expect(billingCurrencyOf({ mayRead: true, plan: answered("FREE") })).toBe("USD");
      expect(billingCurrencyOf({ mayRead: false, plan: answered("GROWTH_SEAT_EUR_MONTHLY") })).toBe(
        "USD",
      );
    });
  });
});
