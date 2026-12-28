/**
 * Whether the PII price can be charged. The one place that decides what a charge with no bill
 * behind it does: refused, and operators are told when it was an admin who accepted.
 * Spec: modules/data-privacy/specs/pii-model-financing.feature
 */
import {
  PiiFinancingNotChargeableError,
  PiiModelUnansweredError,
} from "@langwatch/data-privacy-contract";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import { createLogger } from "@langwatch/observability";

const logger = createLogger("langwatch:data-privacy:pii-acceptance-charge");

export type AcceptanceBilling = Pick<BillingApi, "getPiiChargeability" | "noticePiiNotChargeable">;

export class PiiAcceptanceChargeService {
  static create(input: { billing: AcceptanceBilling }): PiiAcceptanceChargeService {
    return new PiiAcceptanceChargeService(input.billing);
  }

  private constructor(private readonly billing: AcceptanceBilling) {}

  /**
   * Throws unless the bill or credits can be charged now; an unread bill asks for a retry. Staff
   * read the refusal themselves: a notice for them would hold back an admin's for its cool-down.
   */
  async assertChargeable({
    organizationId,
    by,
  }: {
    organizationId: string;
    by: "admin" | "staff";
  }): Promise<void> {
    const chargeability = await this.billing
      .getPiiChargeability({ organizationId })
      .catch((error: unknown) => {
        logger.error({ organizationId, error }, "could not read whether PII can be charged");
        return "unknown" as const;
      });
    if (chargeability === "chargeable") return;
    if (chargeability === "unknown") {
      throw new PiiModelUnansweredError(
        "Whether PII redaction can be charged could not be confirmed; nothing was changed, try again.",
      );
    }
    if (by === "admin") await this.#tellOperators({ organizationId });
    throw new PiiFinancingNotChargeableError();
  }

  /** The admin reads the refusal whether or not operators could be told. */
  async #tellOperators({ organizationId }: { organizationId: string }): Promise<void> {
    try {
      await this.billing.noticePiiNotChargeable({ organizationId });
    } catch (error) {
      logger.error({ organizationId, error }, "the PII not chargeable notice was not sent");
    }
  }
}
