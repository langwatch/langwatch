// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * The one email when a credits bank payment fails after checkout (ADR-250 decision 14).
 * @see enterprise/modules/billing/specs/credits.feature
 */
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryCreditPaymentFailedEmailChannel } from "../../channels/memory/memory.credit-payment-failed-email.channel.ts";
import type { BillingAccountFactsRepository } from "../../repositories/billing-account-facts.repository.ts";
import { MemoryCreditPaymentFailureNoticeRepository } from "../../repositories/memory/memory.credit-payment-failure-notice.repository.ts";
import { creditCheckoutOf, creditCheckoutMetadataOf } from "../../rules/credit-checkout.rules.ts";
import { CreditPaymentFailedNoticeService } from "../credit-payment-failed-notice.service.ts";

const ORGANIZATION = "org_acme";
const EMAILED = {
  organizationName: "ACME",
  amount: "€10.29",
  actionUrl: "https://app.langwatch.example/settings/subscription",
};

const organizations: Pick<
  BillingAccountFactsRepository,
  "findWithAdministrators" | "findMemberEmails"
> = {
  findWithAdministrators: async (id) => ({
    id,
    name: "ACME",
    sentPlanLimitAlert: null,
    administrators: [{ userId: "user_admin", name: "Ana", email: "admin@acme.test" }],
  }),
  findMemberEmails: async ({ userIds }) =>
    [
      { userId: "user_billing", email: "billing@acme.test" },
      { userId: "user_buyer", email: "buyer@acme.test" },
    ].filter((member) => userIds.includes(member.userId)),
};

function checkoutOf({ purchasedByUserId }: { purchasedByUserId?: string }) {
  const reading = creditCheckoutOf(
    creditCheckoutMetadataOf({
      organizationId: ORGANIZATION,
      amountUsdCents: 1000,
      chargedAmountMinor: 850,
      chargedCurrency: "EUR",
      returnTo: "billing",
      ...(purchasedByUserId ? { purchasedByUserId } : {}),
    }),
  );
  if (reading.kind !== "credits") throw new Error("the fixture is not a credits checkout");
  return reading.checkout;
}

function noticeWorld({
  listBillingMembers = async () => [{ userId: "user_billing" }],
}: {
  listBillingMembers?: () => Promise<{ userId: string }[]>;
} = {}) {
  const emails = MemoryCreditPaymentFailedEmailChannel.create();
  const notice = CreditPaymentFailedNoticeService.create({
    notices: MemoryCreditPaymentFailureNoticeRepository.create(),
    organizations,
    billingMembers: { listBillingMembers },
    emails,
    publicBaseUrl: "https://app.langwatch.example",
    now: () => Temporal.Instant.from("2026-12-15T10:00:00Z"),
  });
  return { emails, notice };
}

const failed = (checkout: ReturnType<typeof checkoutOf>) => ({
  stripeCheckoutSessionId: "cs_credits_1",
  checkout,
  amountTotalMinor: 1029,
  currency: "eur",
});

describe("CreditPaymentFailedNoticeService", () => {
  describe("given a buyer's bank payment for credits that failed after checkout", () => {
    /** @scenario "A delayed payment that fails after checkout emails the buyer and billing managers once" */
    it("emails the buyer, the admins and the Billing members once, however often it is told", async () => {
      const { emails, notice } = noticeWorld();
      const checkout = checkoutOf({ purchasedByUserId: "user_buyer" });

      await notice.noticeFailed(failed(checkout));
      await notice.noticeFailed(failed(checkout));

      expect(emails.sent).toEqual([
        { to: "buyer@acme.test", email: EMAILED },
        { to: "admin@acme.test", email: EMAILED },
        { to: "billing@acme.test", email: EMAILED },
      ]);
    });

    it("emails a buyer who also holds the Billing role once", async () => {
      const { emails, notice } = noticeWorld();

      await notice.noticeFailed(failed(checkoutOf({ purchasedByUserId: "user_billing" })));

      expect(emails.sent.map((sent) => sent.to)).toEqual(["billing@acme.test", "admin@acme.test"]);
    });

    it("names the checkout's own amount when Stripe's total is missing", async () => {
      const { emails, notice } = noticeWorld();

      await notice.noticeFailed({ ...failed(checkoutOf({})), amountTotalMinor: null });

      expect(emails.sent[0]?.email.amount).toBe("€8.50");
    });

    it("keeps emailing the others when one address is refused", async () => {
      const { emails, notice } = noticeWorld();
      emails.refuse("admin@acme.test");

      await notice.noticeFailed(failed(checkoutOf({ purchasedByUserId: "user_buyer" })));

      expect(emails.sent.map((sent) => sent.to)).toEqual(["buyer@acme.test", "billing@acme.test"]);
    });

    it("emails on the redelivery when looking up the recipients failed the first time", async () => {
      let lookups = 0;
      const { emails, notice } = noticeWorld({
        listBillingMembers: async () => {
          lookups += 1;
          if (lookups === 1) throw new Error("authz unavailable");
          return [{ userId: "user_billing" }];
        },
      });
      const checkout = checkoutOf({ purchasedByUserId: "user_buyer" });

      await expect(notice.noticeFailed(failed(checkout))).rejects.toThrow("authz unavailable");
      await notice.noticeFailed(failed(checkout));

      expect(emails.sent.map((sent) => sent.to)).toEqual([
        "buyer@acme.test",
        "admin@acme.test",
        "billing@acme.test",
      ]);
    });
  });
});
