/**
 * Who stands behind a PII evaluator, guardrail or /v1/pii call on LangWatch Cloud: LangWatch pays
 * for traces only. Spec: modules/data-privacy/specs/pii-checks-need-a-payer.feature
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
 * `organization`: priced as before. `langwatch`: ours to pay, by the operator's exemption.
 * `traces_only`: LangWatch pays for its traces and for nothing else. `unpaid`: no accepted price
 * or no bill behind it, once the release flag asks for one.
 */
export type PiiCheckCover =
  | Readonly<{ kind: "organization" }>
  | Readonly<{ kind: "langwatch" }>
  | Readonly<{ kind: "traces_only" }>
  | Readonly<{ kind: "unpaid"; reason: PiiCheckRefusal }>;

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

  /** Organizations exempt from the payer rules: a financed one runs free, any other is priced. */
  readonly #exempt: ProjectLookupCacheService<boolean>;
  /** Why an organization outside the financed ones is refused, or `none`. */
  readonly #refusals: ProjectLookupCacheService<PiiCheckRefusal | "none">;

  private constructor(private readonly deps: CheckPayerDependencies) {
    this.#exempt = ProjectLookupCacheService.create({ ttlMs: COVER_TTL_MS, now: deps.now });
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
    const financed = financedRouteOf({ state, use }) === "refused";
    const exempt = await this.#exempt.get(organizationId, () =>
      this.#isOn({ flag: PII_CHECKS_UNPAID_FLAG, organizationId }),
    );
    if (financed) return { kind: exempt ? "langwatch" : "traces_only" };
    if (exempt) return { kind: "organization" };
    const refusal = await this.#refusals.get(organizationId, () =>
      this.#refusalOf({ organizationId }),
    );
    return refusal === "none" ? { kind: "organization" } : { kind: "unpaid", reason: refusal };
  }

  async #refusalOf({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<PiiCheckRefusal | "none"> {
    if (!(await this.#isOn({ flag: PII_CHECKS_NEED_PAYER_FLAG, organizationId }))) return "none";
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
