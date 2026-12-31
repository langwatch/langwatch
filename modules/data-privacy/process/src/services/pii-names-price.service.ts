/**
 * A rule starts hiding names or places only once the organization can pay and an admin accepted
 * the price. Self-hosted it needs a license, only while no rule of the organization hides names.
 * Spec: modules/data-privacy/specs/pii-names-need-price.feature
 */
import {
  type DataPrivacyPolicy,
  hidesNames,
  PiiModelUnansweredError,
  PiiNamesLicenseRequiredError,
  PiiNamesPaymentRequiredError,
  PiiNamesPriceNotAcceptedError,
} from "@langwatch/data-privacy-contract";
import { type BillingApi, STRICT_CREDITS_FLAG } from "@langwatch/enterprise-billing-contract";
import { type EntitlementApi, isEnterpriseTier } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createLogger } from "@langwatch/observability";

import type { DataPrivacyDirectoryReader } from "../app/data-privacy.app.ts";
import { PII_REDACTION_MODEL_FLAG } from "../rules/pii-redaction-model.rules.ts";
import { isPayingForStrict } from "../rules/pii-redaction-payer.rules.ts";
import type { DataPrivacyService } from "./data-privacy.service.ts";
import type {
  PiiAfter,
  PiiModelFinancingService,
  RuleTarget,
} from "./pii-model-financing.service.ts";
import type { PiiNamesRuleCountService } from "./pii-names-rule-count.service.ts";
import type { PiiRedactionModelAcceptanceService } from "./pii-redaction-model-acceptance.service.ts";

const logger = createLogger("langwatch:data-privacy:pii-names-price");

type NamesPriceDependencies = {
  rules: Pick<DataPrivacyService, "listOrganizationRules" | "readResolvedForProject">;
  directory: Pick<DataPrivacyDirectoryReader, "findOrganizationDirectory">;
  namesRules: Pick<PiiNamesRuleCountService, "count">;
  acceptance: Pick<PiiRedactionModelAcceptanceService, "isAccepted">;
  financing: Pick<PiiModelFinancingService, "stateOf" | "isOnFreePlan">;
  billing: Pick<BillingApi, "getCreditPayer">;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  entitlements: Pick<EntitlementApi, "getActivePlan">;
  /** Self-hosted there is no price to accept, only the license to have. */
  selfHosted: boolean;
};

export class PiiNamesPriceService {
  static create(deps: NamesPriceDependencies): PiiNamesPriceService {
    return new PiiNamesPriceService(deps);
  }

  private constructor(private readonly deps: NamesPriceDependencies) {}

  /** @throws when the write starts hiding names without the license, a way to pay or the price. */
  async assertWritable({
    target,
    piiAfter,
  }: {
    target: RuleTarget;
    piiAfter: PiiAfter;
  }): Promise<void> {
    const { organizationId } = target;
    const rules = await this.deps.rules.listOrganizationRules({ organizationId });
    const stored = rules.find((rule) => isRuleAt({ rule, target }));
    if (!hidesNames(piiAfter(stored?.config))) return;
    if (this.deps.selfHosted) {
      const directory = await this.deps.directory.findOrganizationDirectory({ organizationId });
      if ((await this.deps.namesRules.count({ rules, directory })) > 0) return;
      return this.#assertLicensed({ organizationId });
    }
    if (await this.#hidNamesBefore({ target, rules, stored })) return;
    await this.#assertPaid({ organizationId });
  }

  /** By the rule itself, by the organization's, or by whichever one a project inherits. */
  async #hidNamesBefore({
    target,
    rules,
    stored,
  }: {
    target: RuleTarget;
    rules: readonly DataPrivacyPolicy[];
    stored: DataPrivacyPolicy | undefined;
  }): Promise<boolean> {
    const wider = rules.find(({ scopeType, personalOnly }) => {
      return scopeType === "ORGANIZATION" && !personalOnly;
    });
    if (hidesNames(stored?.config.pii) || hidesNames(wider?.config.pii)) return true;
    if (target.scope.scopeType !== "PROJECT") return false;
    const projectId = target.scope.scopeId;
    return hidesNames((await this.deps.rules.readResolvedForProject({ projectId })).pii);
  }

  /** A plan that cannot be read refuses nothing: hiding too much is the safe side. */
  async #assertLicensed({ organizationId }: { organizationId: string }): Promise<void> {
    const type = await this.deps.entitlements.getActivePlan({ organizationId }).then(
      (plan) => plan.type,
      (error: unknown) => {
        logger.warn({ error, organizationId }, "names saved without reading the license");
        return undefined;
      },
    );
    if (type !== undefined && !isEnterpriseTier(type)) throw new PiiNamesLicenseRequiredError();
  }

  /** Nothing to pay while LangWatch does. Where the model is not offered, a paid plan covers it. */
  async #assertPaid({ organizationId }: { organizationId: string }): Promise<void> {
    const { state } = await this.deps.financing.stateOf({ organizationId });
    if (state === "financed" || state === "capped") return;
    if (!(await this.#isReleased({ flag: PII_REDACTION_MODEL_FLAG, organizationId }))) {
      if (!(await this.deps.financing.isOnFreePlan({ organizationId }))) return;
      throw new PiiNamesPaymentRequiredError({ reason: "free_plan" });
    }
    if (await this.#isReleased({ flag: STRICT_CREDITS_FLAG, organizationId })) {
      await this.#assertPayer({ organizationId });
    }
    if (!(await this.deps.acceptance.isAccepted({ organizationId }))) {
      throw new PiiNamesPriceNotAcceptedError();
    }
  }

  /** Read afresh, so a save right after buying credits goes through. */
  async #assertPayer({ organizationId }: { organizationId: string }): Promise<void> {
    const { payer } = await this.deps.billing.getCreditPayer({ organizationId });
    if (payer === "unknown") {
      throw new PiiModelUnansweredError(
        "Whether your organization can pay could not be confirmed. The PII rule was not changed; try again.",
        { retryable: true },
      );
    }
    if (!isPayingForStrict(payer)) throw new PiiNamesPaymentRequiredError({ reason: "no_credits" });
  }

  #isReleased({
    flag,
    organizationId,
  }: {
    flag: typeof PII_REDACTION_MODEL_FLAG | typeof STRICT_CREDITS_FLAG;
    organizationId: string;
  }): Promise<boolean> {
    return this.deps.featureFlags.isEnabled(flag, { kind: "organization", organizationId });
  }
}

function isRuleAt({ rule, target }: { rule: DataPrivacyPolicy; target: RuleTarget }): boolean {
  return (
    rule.scopeType === target.scope.scopeType &&
    rule.scopeId === target.scope.scopeId &&
    rule.personalOnly === target.personalOnly
  );
}
