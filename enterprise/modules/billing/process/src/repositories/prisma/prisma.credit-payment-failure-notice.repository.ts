// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { toDate, type Instant } from "@langwatch/time";

import { CreditPaymentFailureNoticeRepository } from "../credit-payment-failure-notice.repository.ts";

type CreditPaymentFailureNoticeTable = Pick<PrismaClient, "creditPaymentFailureNotice">;

/** The claims over their own table; the checkout session id is unique. */
export class PrismaCreditPaymentFailureNoticeRepository extends CreditPaymentFailureNoticeRepository {
  private constructor(private readonly prisma: CreditPaymentFailureNoticeTable) {
    super();
  }

  static create(
    prisma: CreditPaymentFailureNoticeTable,
  ): PrismaCreditPaymentFailureNoticeRepository {
    return new PrismaCreditPaymentFailureNoticeRepository(prisma);
  }

  async claim({
    organizationId,
    stripeCheckoutSessionId,
    at,
  }: {
    organizationId: string;
    stripeCheckoutSessionId: string;
    at: Instant;
  }): Promise<boolean> {
    // ON CONFLICT DO NOTHING: two deliveries racing on one session claim it once.
    const { count } = await this.prisma.creditPaymentFailureNotice.createMany({
      data: [{ organizationId, stripeCheckoutSessionId, claimedAt: toDate(at) }],
      skipDuplicates: true,
    });
    return count === 1;
  }
}
