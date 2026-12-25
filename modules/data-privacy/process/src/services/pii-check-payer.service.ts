/**
 * Who stands behind a PII evaluator, guardrail or /v1/pii call on LangWatch Cloud. No payer is
 * asked for until release_pii_checks_need_payer is on.
 * Spec: modules/data-privacy/specs/pii-checks-need-a-payer.feature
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
import type { PiiModelFinancingService } from "./pii-model-financing.service.ts";
import type { PiiRedactionModelAcceptanceService } from "./pii-redaction-model-acceptance.service.ts";
import { ProjectLookupCacheService } from "./project-lookup-cache.service.ts";

const logger = createLogger("langwatch:data-privacy:pii-check-payer");

/** Each organization's flags, acceptance and payer are read once a minute. */
const COVER_TTL_MS = 60_000;

/**
 * `organization`: priced as before. `langwatch`: ours to pay; `exempt` by an operator, so /v1/pii
 * asks for no accepted price either. `traces_only` and `unpaid` (no accepted price, or no bill
 * behind it) are refusals, given only once the release flag asks for a payer.
 */
export type PiiCheckCover =
  | Readonly<{ kind: "organization" }>
  | Readonly<{ kind: "langwatch"; exempt: boolean }>
  | Readonly<{ kind: "traces_only" }>
  | Readonly<{ kind: "unpaid"; reason: PiiCheckRefusal }>;

type PayerRules = Readonly<{ needed: boolean; exempt: boolean }>;

type CheckPayerDependencies = {
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  financing: Pick<PiiModelFinancingService, "stateOf">;
  acceptance: Pick<PiiRedactionModelAcceptanceService, "isAccepted">;
  billing: Pick<BillingApi, "getPiiChargeability">;
  now?: () => number;
};

export class PiiCheckPayerService {
  static create(input: CheckPayerDependencies): PiiCheckPayerService {
    return new PiiCheckPayerService(input);
  }

  /** Whether the organization's checks need a payer, and whether an operator exempts it. */
  readonly #rules: ProjectLookupCacheService<PayerRules>;
  /** Why an organization outside the financed ones is refused, or `none`. */
  readonly #refusals: ProjectLookupCacheService<PiiCheckRefusal | "none">;

  private constructor(private readonly deps: CheckPayerDependencies) {
    this.#rules = ProjectLookupCacheService.create({ ttlMs: COVER_TTL_MS, now: deps.now });
    this.#refusals = ProjectLookupCacheService.create({ ttlMs: COVER_TTL_MS, now: deps.now });
  }

  async coverOf({
    organizationId,
    use,
  }: {
    organizationId: string;
    use: "evaluations" | "gateway";
  }): Promise<PiiCheckCover> {
    const { state } = await this.deps.financing.stateOf({ organizationId });
    const financed = financedRouteOf({ state, use }) === "payer_rule";
    const { needed, exempt } = await this.#rules.get(organizationId, () =>
      this.#rulesOf({ organizationId }),
    );
    const refusable = needed && !exempt;
    if (financed) return refusable ? { kind: "traces_only" } : { kind: "langwatch", exempt };
    if (!refusable) return { kind: "organization" };
    const refusal = await this.#refusals.get(organizationId, () =>
      this.#refusalOf({ organizationId }),
    );
    return refusal === "none" ? { kind: "organization" } : { kind: "unpaid", reason: refusal };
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
  }: {
    organizationId: string;
  }): Promise<PiiCheckRefusal | "none"> {
    if (!(await this.deps.acceptance.isAccepted({ organizationId }))) return "price_not_accepted";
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
