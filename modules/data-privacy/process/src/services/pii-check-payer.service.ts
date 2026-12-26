/**
 * Who stands behind a PII evaluator, guardrail or /v1/pii call on LangWatch Cloud. No payer is
 * asked for until release_pii_checks_need_payer is on; the monthly maximum always holds.
 * Specs: pii-checks-need-a-payer.feature, pii-checks-monthly-maximum.feature
 */
import type { PiiCheckRefusal } from "@langwatch/data-privacy-contract";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createLogger } from "@langwatch/observability";

import { financedRouteOf } from "../rules/pii-model-financing.rules.ts";
import {
  failureName,
  PII_CHECKS_NEED_PAYER_FLAG,
  PII_CHECKS_UNPAID_FLAG,
} from "../rules/pii-redaction-model.rules.ts";
import type { PiiCheckState, PiiCheckTermsService } from "./pii-check-terms.service.ts";
import type { PiiModelFinancingService } from "./pii-model-financing.service.ts";
import type { PiiRedactionModelAcceptanceService } from "./pii-redaction-model-acceptance.service.ts";
import { ProjectLookupCacheService } from "./project-lookup-cache.service.ts";

const logger = createLogger("langwatch:data-privacy:pii-check-payer");

/** Each organization's flags, acceptance and payer are read once a minute. */
const COVER_TTL_MS = 60_000;

/**
 * `organization`: priced. `langwatch`: ours to pay; `exempt` by staff, so /v1/pii asks for no
 * accepted price either. `traces_only` and `unpaid` are refusals, given only once the release
 * flag asks for a payer, except the monthly maximum, which always refuses.
 */
export type PiiCheckCover =
  | Readonly<{ kind: "organization"; checksPriceAccepted: boolean }>
  | Readonly<{ kind: "langwatch"; exempt: boolean }>
  | Readonly<{ kind: "traces_only" }>
  | Readonly<{ kind: "unpaid"; reason: PiiCheckRefusal }>;

type PayerRules = Readonly<{ needed: boolean; exempt: boolean }>;

type CheckPayerDependencies = {
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  financing: Pick<PiiModelFinancingService, "stateOf">;
  acceptance: Pick<PiiRedactionModelAcceptanceService, "isAccepted">;
  billing: Pick<BillingApi, "getPiiChargeability">;
  terms: Pick<PiiCheckTermsService, "stateOf">;
  now?: () => number;
};

export class PiiCheckPayerService {
  static create(input: CheckPayerDependencies): PiiCheckPayerService {
    return new PiiCheckPayerService(input);
  }

  /** Whether the organization's checks need a payer, and whether an operator exempts it. */
  readonly #rules: ProjectLookupCacheService<PayerRules>;
  /** Why an organization that pays is refused, or `none`; by its id and accepted price. */
  readonly #refusals: ProjectLookupCacheService<PiiCheckRefusal | "none">;

  private constructor(private readonly deps: CheckPayerDependencies) {
    this.#rules = ProjectLookupCacheService.create({ ttlMs: COVER_TTL_MS, now: deps.now });
    this.#refusals = ProjectLookupCacheService.create({ ttlMs: COVER_TTL_MS, now: deps.now });
  }

  async coverOf({
    organizationId,
    use,
    paidOnly = false,
  }: {
    organizationId: string;
    use: "evaluations" | "gateway";
    /** The call names its payer itself (ADR-276): only the monthly maximum holds for it. */
    paidOnly?: boolean;
  }): Promise<PiiCheckCover> {
    const checks = await this.#checksOf({ organizationId });
    if (checks?.paused) return { kind: "unpaid", reason: "monthly_maximum_reached" };
    const checksPriceAccepted = checks?.checksPriceAccepted ?? false;
    if (paidOnly) return { kind: "organization", checksPriceAccepted };
    // Terms unread and no price for the whole organization: it may be kept free, so nobody pays.
    if (!checks && !(await this.#isOrganizationPriceAccepted({ organizationId }))) {
      return { kind: "langwatch", exempt: true };
    }
    if (checks?.terms === "kept_free") return { kind: "langwatch", exempt: true };
    // Not read once the checks have a price of their own: who pays for traces no longer matters.
    const financed = !checksPriceAccepted && (await this.#isFinanced({ organizationId, use }));
    const { needed, exempt } = await this.#rules.get(organizationId, () =>
      this.#rulesOf({ organizationId }),
    );
    const refusable = needed && !exempt;
    if (financed) return refusable ? { kind: "traces_only" } : { kind: "langwatch", exempt };
    if (!refusable) return { kind: "organization", checksPriceAccepted };
    const refusal = await this.#refusals.get(`${organizationId}:${checksPriceAccepted}`, () =>
      this.#refusalOf({ organizationId, checksPriceAccepted }),
    );
    return refusal === "none"
      ? { kind: "organization", checksPriceAccepted }
      : { kind: "unpaid", reason: refusal };
  }

  async #isFinanced({
    organizationId,
    use,
  }: {
    organizationId: string;
    use: "evaluations" | "gateway";
  }): Promise<boolean> {
    const { state } = await this.deps.financing.stateOf({ organizationId });
    return financedRouteOf({ state, use }) === "payer_rule";
  }

  /** Asked only while the terms are unread, so one that cannot be read either refuses nothing. */
  async #isOrganizationPriceAccepted(input: { organizationId: string }): Promise<boolean> {
    try {
      return await this.deps.acceptance.isAccepted(input);
    } catch {
      return false;
    }
  }

  /** Undefined when unread: the check then runs, and is priced only by the organization's price. */
  async #checksOf({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<PiiCheckState | undefined> {
    try {
      return await this.deps.terms.stateOf({ organizationId });
    } catch (error) {
      logger.warn(
        { organizationId, reason: failureName(error) },
        "could not read the terms of PII checks; the check runs without them",
      );
      return undefined;
    }
  }

  async #rulesOf({ organizationId }: { organizationId: string }): Promise<PayerRules> {
    const [needed, exempt] = await Promise.all([
      this.#isOn({ flag: PII_CHECKS_NEED_PAYER_FLAG, organizationId }),
      this.#isOn({ flag: PII_CHECKS_UNPAID_FLAG, organizationId }),
    ]);
    return { needed, exempt };
  }

  async #refusalOf({
    organizationId,
    checksPriceAccepted,
  }: {
    organizationId: string;
    checksPriceAccepted: boolean;
  }): Promise<PiiCheckRefusal | "none"> {
    const accepted =
      checksPriceAccepted || (await this.deps.acceptance.isAccepted({ organizationId }));
    if (!accepted) return "price_not_accepted";
    return (await this.#cannotBeCharged({ organizationId })) ? "not_chargeable" : "none";
  }

  /** Only a definite no refuses: a check is not dropped because billing could not be read. */
  async #cannotBeCharged({ organizationId }: { organizationId: string }): Promise<boolean> {
    try {
      const chargeability = await this.deps.billing.getPiiChargeability({ organizationId });
      return chargeability === "not_chargeable";
    } catch (error) {
      logger.warn(
        { organizationId, reason: failureName(error) },
        "could not read whether PII checks can be charged; the check runs",
      );
      return false;
    }
  }

  #isOn({
    flag,
    organizationId,
  }: {
    flag: typeof PII_CHECKS_UNPAID_FLAG | typeof PII_CHECKS_NEED_PAYER_FLAG;
    organizationId: string;
  }): Promise<boolean> {
    return this.deps.featureFlags.isEnabled(flag, { kind: "organization", organizationId });
  }
}
