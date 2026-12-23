/**
 * Whether someone pays for an organization's priced Strict checks, once prepaid credits are
 * released for it (ADR-250). Shared by the traces routing and the /v1/pii door, one read a minute.
 * Spec: modules/data-privacy/specs/strict-from-credits.feature
 */
import {
  type BillingApi,
  type CreditPayer,
  STRICT_CREDITS_FLAG,
} from "@langwatch/enterprise-billing-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createLogger } from "@langwatch/observability";

import { isPayingForStrict } from "../rules/pii-redaction-payer.rules.ts";
import { ProjectLookupCacheService } from "./project-lookup-cache.service.ts";

const logger = createLogger("langwatch:data-privacy:strict-payer");

/** The release flag and billing's payer are each read once a minute per organization. */
const PAYER_TTL_MS = 60_000;

/**
 * `not_released`: the flag is off, priced as before. `paid`: credits or the bill pay;
 * `balanceUnread` when billing named the bill only because the balance was unreadable.
 * `unpaid`: nobody does, or the balance was unreadable; `firstInAMinute` when this call asked.
 */
export type StrictPayment =
  | Readonly<{ kind: "not_released" }>
  | Readonly<{ kind: "paid"; payer: CreditPayer; balanceUnread: boolean }>
  | Readonly<{ kind: "unpaid"; payer: CreditPayer; firstInAMinute: boolean }>;

/** Billing's answer as kept for a minute: the payer, and whether the balance was unreadable. */
type PayerRead = Readonly<{ payer: CreditPayer; balanceUnread: boolean }>;

type PayerDependencies = {
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  billing: Pick<BillingApi, "getCreditPayer" | "noticeCreditsRanOut">;
  now?: () => number;
};

export class PiiRedactionPayerService {
  static create(input: PayerDependencies): PiiRedactionPayerService {
    return new PiiRedactionPayerService(input);
  }

  /** Whether credits are released for each organization, keyed by organization id. */
  readonly #released: ProjectLookupCacheService<boolean>;
  /** Billing's payer of each organization; a failed read is not kept. */
  readonly #payers: ProjectLookupCacheService<PayerRead>;
  private readonly deps: PayerDependencies;

  private constructor(deps: PayerDependencies) {
    this.deps = deps;
    this.#released = ProjectLookupCacheService.create({ ttlMs: PAYER_TTL_MS, now: deps.now });
    this.#payers = ProjectLookupCacheService.create({ ttlMs: PAYER_TTL_MS, now: deps.now });
  }

  /**
   * Who pays for the organization's next priced Strict check. A failed flag or payer read
   * throws, and the caller keeps the check off the model: inside the minute a burst may run
   * after credits ran out, which billing absorbs (ADR-250 decision 9). `paidOnly` always asks.
   */
  async paymentOf({
    organizationId,
    paidOnly = false,
  }: {
    organizationId: string;
    paidOnly?: boolean;
  }): Promise<StrictPayment> {
    const released = await this.#released.get(organizationId, () =>
      this.deps.featureFlags.isEnabled(STRICT_CREDITS_FLAG, {
        kind: "organization",
        organizationId,
      }),
    );
    if (!released && !paidOnly) return { kind: "not_released" };

    let firstInAMinute = false;
    const { payer, balanceUnread } = await this.#payers.get(organizationId, async () => {
      firstInAMinute = true;
      const read = await this.deps.billing.getCreditPayer({ organizationId });
      if (read.payer === "none" && released) await this.#tellRanOut({ organizationId });
      return { payer: read.payer, balanceUnread: read.balanceNanoUsd === null };
    });
    return isPayingForStrict(payer)
      ? { kind: "paid", payer, balanceUnread }
      : { kind: "unpaid", payer, firstInAMinute };
  }

  /** Billing's one credits ran out email, asked once a minute; a failure never fails routing. */
  async #tellRanOut({ organizationId }: { organizationId: string }): Promise<void> {
    try {
      await this.deps.billing.noticeCreditsRanOut({ organizationId });
    } catch (error) {
      logger.error(
        { organizationId, error },
        "could not ask billing for the credits ran out email",
      );
    }
  }
}
