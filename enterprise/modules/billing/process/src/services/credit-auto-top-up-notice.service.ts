// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { AUTO_TOP_UP_CONFIRM_DAYS, type Currency } from "@langwatch/enterprise-billing-contract";
import type { CreditsAutoTopUpEmailProps } from "@langwatch/mail";
import { createLogger } from "@langwatch/observability";
import type { Instant } from "@langwatch/time";

import type {
  AutoTopUpAgreementRecord,
  AutoTopUpAttemptRecord,
} from "../repositories/credit-auto-top-up.repository.ts";
import { emailDateOf, nextUtcMonthStartOf } from "../rules/credit-auto-top-up.rules.ts";
import { creditPageUrlOf } from "../rules/credit-checkout.rules.ts";
import type { CreditsPaymentAlert, NotificationService } from "./billing-usage-notice.service.ts";

const logger = createLogger("langwatch:billing:creditAutoTopUpNotice");

/** One auto top-up email for an organisation's billing people; the name is filled in on sending. */
export type AutoTopUpMail = Readonly<{
  organizationId: string;
  email: DistributiveOmit<CreditsAutoTopUpEmailProps, "organizationName">;
}>;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

type CreditAutoTopUpNoticeOptions = Readonly<{
  mail: (mail: AutoTopUpMail) => Promise<void>;
  alerts?: Pick<NotificationService, "sendSlackCreditsPayment">;
  publicBaseUrl: string;
}>;

/**
 * What auto top-up tells people (ADR-253 decision 13): the admins' emails and ops' Slack alerts.
 * Neither ever stops a charge or a turn-off: a refused one is logged.
 */
export class CreditAutoTopUpNoticeService {
  private constructor(private readonly options: CreditAutoTopUpNoticeOptions) {}

  static create(options: CreditAutoTopUpNoticeOptions): CreditAutoTopUpNoticeService {
    return new CreditAutoTopUpNoticeService(options);
  }

  /** The bank asked for the cardholder: the pay link and the void date; false when not sent. */
  async confirmPayment({
    attempt,
    confirmUrl,
    at,
  }: {
    attempt: AutoTopUpAttemptRecord;
    confirmUrl: string;
    at: Instant;
  }): Promise<boolean> {
    return this.#mail({
      organizationId: attempt.organizationId,
      email: {
        kind: "confirm_payment",
        actionUrl: confirmUrl,
        charge: chargeOf(attempt),
        creditUsd: usdOf(attempt.amountUsdCents),
        confirmBy: emailDateOf({ at: at.add({ hours: 24 * AUTO_TOP_UP_CONFIRM_DAYS }) }),
      },
    });
  }

  /** Turned off by a decline or an unconfirmed payment: how to turn it on again. */
  async turnedOff({
    agreement,
    reason,
  }: {
    agreement: AutoTopUpAgreementRecord;
    reason: "declined" | "not_chargeable" | "not_confirmed";
  }): Promise<void> {
    await this.#mail({
      organizationId: agreement.organizationId,
      email: {
        kind: "turned_off",
        reason,
        actionUrl: this.#creditPageUrl(),
        charge: chargeOf(agreement),
        creditUsd: usdOf(agreement.amountUsdCents),
      },
    });
  }

  /** The monthly limit is reached: no top-up until the 1st. False when the email was not sent. */
  async limitReached({
    agreement,
    at,
  }: {
    agreement: AutoTopUpAgreementRecord;
    at: Instant;
  }): Promise<boolean> {
    return this.#mail({
      organizationId: agreement.organizationId,
      email: {
        kind: "limit_reached",
        actionUrl: this.#creditPageUrl(),
        monthlyLimitUsd: usdOf(agreement.monthlyLimitUsdCents),
        resumesOn: emailDateOf({ at: nextUtcMonthStartOf({ at }) }),
      },
    });
  }

  async alert({
    agreement,
    event,
    stripeId,
    amount,
    reason,
  }: {
    agreement: AutoTopUpAgreementRecord;
    event: CreditsPaymentAlert["event"];
    stripeId: string;
    amount?: string;
    reason?: string | null;
  }): Promise<void> {
    try {
      await this.options.alerts?.sendSlackCreditsPayment({
        event,
        organizationId: agreement.organizationId,
        amount: amount ?? `${usdOf(agreement.amountUsdCents)} (${chargeOf(agreement)} plus tax)`,
        stripeId,
        ...(reason ? { reason } : {}),
      });
    } catch (error) {
      logger.error(
        { error, organizationId: agreement.organizationId },
        "Auto top-up alert not posted",
      );
    }
  }

  /** "$25.00 plus $5.25 tax": what a paid top-up charged, as ops read it. */
  chargedWithTax({
    attempt,
    taxMinor,
  }: {
    attempt: AutoTopUpAttemptRecord;
    taxMinor: number | null;
  }): string {
    const tax = moneyOf({ minor: taxMinor ?? 0, currency: attempt.chargedCurrency });
    return `${chargeOf(attempt)} plus ${tax} tax`;
  }

  #creditPageUrl(): string {
    return creditPageUrlOf({ publicBaseUrl: this.options.publicBaseUrl, returnTo: "billing" });
  }

  async #mail(mail: AutoTopUpMail): Promise<boolean> {
    try {
      await this.options.mail(mail);
      return true;
    } catch (error) {
      logger.error({ error, organizationId: mail.organizationId }, "Auto top-up email not sent");
      return false;
    }
  }
}

function chargeOf(charge: { chargedAmountMinor: number; chargedCurrency: Currency }): string {
  return moneyOf({ minor: charge.chargedAmountMinor, currency: charge.chargedCurrency });
}

/** "$25.00" or "€21.25": two decimals always, as receipts and the emails say money. */
function moneyOf({ minor, currency }: { minor: number; currency: Currency }): string {
  return new Intl.NumberFormat(currency === "EUR" ? "en-IE" : "en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
  }).format(minor / 100);
}

function usdOf(cents: number): string {
  return moneyOf({ minor: cents, currency: "USD" });
}
