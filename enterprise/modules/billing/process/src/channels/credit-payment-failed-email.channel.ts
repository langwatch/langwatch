// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { CreditPaymentFailedEmailProps } from "@langwatch/mail";

/** One "your credits payment did not go through" email, as billing hands it to the mail. */
export type CreditPaymentFailedEmail = CreditPaymentFailedEmailProps;

/** The failed credits payment mail (ADR-250 decision 14); the memory tier records it. */
export abstract class CreditPaymentFailedEmailChannel {
  abstract send(input: { to: string; email: CreditPaymentFailedEmail }): Promise<void>;
}
