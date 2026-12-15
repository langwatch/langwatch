// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { AuthzApi } from "@langwatch/authz-contract";
import { createLogger } from "@langwatch/observability";
import { type Instant, nowInstant } from "@langwatch/time";

import type { CreditPaymentFailedEmailChannel } from "../channels/credit-payment-failed-email.channel.ts";
import type { BillingAccountFactsRepository } from "../repositories/billing-account-facts.repository.ts";
import type { CreditPaymentFailureNoticeRepository } from "../repositories/credit-payment-failure-notice.repository.ts";
import { type CreditCheckoutMetadata, creditPageUrlOf } from "../rules/credit-checkout.rules.ts";

const logger = createLogger("langwatch:billing:creditPaymentFailed");

type CreditPaymentFailedNoticeOptions = Readonly<{
  notices: Pick<CreditPaymentFailureNoticeRepository, "claim">;
  organizations: Pick<BillingAccountFactsRepository, "findWithAdministrators" | "findMemberEmails">;
  /** Who holds the Billing role; absent where no authorization is composed, then admins only. */
  billingMembers?: Pick<AuthzApi, "listBillingMembers">;
  emails: CreditPaymentFailedEmailChannel;
  publicBaseUrl: string;
  now?: () => Instant;
}>;

/** A credits checkout whose delayed bank payment failed after the buyer left checkout. */
export type FailedCreditPayment = Readonly<{
  stripeCheckoutSessionId: string;
  checkout: CreditCheckoutMetadata;
  /** What Stripe asked, tax included, in the currency's minor unit; null when it names none. */
  amountTotalMinor: number | null;
  currency: string | null;
}>;

/**
 * The one email when a credits bank payment fails after checkout (ADR-250 decision 14): to the
 * buyer, the admins and the Billing members, as the payment recovery mail goes. The claim is taken
 * after the recipients are read and before sending: a failed lookup leaves no claim, so Stripe's
 * retry still emails, and a redelivery after the claim sends nothing; a refused address is logged.
 */
export class CreditPaymentFailedNoticeService {
  private constructor(private readonly options: CreditPaymentFailedNoticeOptions) {}

  static create(options: CreditPaymentFailedNoticeOptions): CreditPaymentFailedNoticeService {
    return new CreditPaymentFailedNoticeService(options);
  }

  async noticeFailed(failed: FailedCreditPayment): Promise<void> {
    const { checkout, stripeCheckoutSessionId } = failed;
    const { organizationId } = checkout;
    const { notices, now = nowInstant } = this.options;
    const { organizationName, recipients } = await this.#recipientsOf(checkout);
    const claimed = await notices.claim({ organizationId, stripeCheckoutSessionId, at: now() });
    if (!claimed) return;
    const email = {
      organizationName,
      amount: amountOf(failed),
      actionUrl: creditPageUrlOf({
        publicBaseUrl: this.options.publicBaseUrl,
        returnTo: "billing",
      }),
    };
    for (const to of recipients) {
      try {
        await this.options.emails.send({ to, email });
      } catch (error) {
        logger.error({ error, organizationId }, "failed credits payment email refused");
      }
    }
  }

  /** The buyer first, then admins and Billing members with an address, each once. */
  async #recipientsOf({ organizationId, purchasedByUserId }: CreditCheckoutMetadata) {
    const { organizations, billingMembers } = this.options;
    const organization = await organizations.findWithAdministrators(organizationId);
    const holders = billingMembers
      ? await billingMembers.listBillingMembers({ organizationId })
      : [];
    const holderIds = holders.map((holder) => holder.userId);
    const userIds = purchasedByUserId ? [purchasedByUserId, ...holderIds] : holderIds;
    const members = await organizations.findMemberEmails({ organizationId, userIds });
    const emailOf = (userId: string) => members.find((member) => member.userId === userId)?.email;
    const buyer = purchasedByUserId ? emailOf(purchasedByUserId) : undefined;
    const admins = (organization?.administrators ?? []).flatMap((admin) =>
      admin.email ? [admin.email] : [],
    );
    const billing = holderIds.flatMap((userId) => emailOf(userId) ?? []);
    return {
      organizationName: organization?.name ?? "Your organization",
      recipients: [...new Set([...(buyer ? [buyer] : []), ...admins, ...billing])],
    };
  }
}

/** "€10.29": Stripe's total, tax included, or the checkout's own charge when it names none. */
function amountOf({ amountTotalMinor, currency, checkout }: FailedCreditPayment): string {
  const minor = amountTotalMinor ?? checkout.chargedAmountMinor;
  const code = (amountTotalMinor === null ? null : currency) ?? checkout.chargedCurrency;
  return new Intl.NumberFormat("en-GB", { style: "currency", currency: code.toUpperCase() }).format(
    minor / 100,
  );
}
