/**
 * On LangWatch Cloud a rule starts hiding names or places only once an organization admin accepted
 * the price; one that already did is left alone.
 * Spec: modules/data-privacy/specs/pii-names-need-price.feature
 */
import {
  type DataPrivacyPolicy,
  hidesNames,
  PiiNamesPriceNotAcceptedError,
} from "@langwatch/data-privacy-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";

import { PII_REDACTION_MODEL_FLAG } from "../rules/pii-redaction-model.rules.ts";
import type { DataPrivacyService } from "./data-privacy.service.ts";
import type {
  PiiAfter,
  PiiModelFinancingService,
  RuleTarget,
} from "./pii-model-financing.service.ts";
import type { PiiRedactionModelAcceptanceService } from "./pii-redaction-model-acceptance.service.ts";

type NamesPriceDependencies = {
  rules: Pick<DataPrivacyService, "listOrganizationRules" | "getResolvedForProject">;
  acceptance: Pick<PiiRedactionModelAcceptanceService, "isAccepted">;
  financing: Pick<PiiModelFinancingService, "stateOf">;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  /** Self-hosted there is no price to accept. */
  selfHosted: boolean;
};

export class PiiNamesPriceService {
  static create(deps: NamesPriceDependencies): PiiNamesPriceService {
    return new PiiNamesPriceService(deps);
  }

  private constructor(private readonly deps: NamesPriceDependencies) {}

  /** @throws PiiNamesPriceNotAcceptedError when the write starts hiding names without the price. */
  async assertWritable({
    target,
    piiAfter,
  }: {
    target: RuleTarget;
    piiAfter: PiiAfter;
  }): Promise<void> {
    if (this.deps.selfHosted) return;
    const { organizationId } = target;
    const rules = await this.deps.rules.listOrganizationRules({ organizationId });
    const stored = rules.find((rule) => isRuleAt({ rule, target }));
    if (!hidesNames(piiAfter(stored?.config))) return;
    if (await this.#hidNamesBefore({ target, rules, stored })) return;
    if (await this.#isPriceOpen({ organizationId })) throw new PiiNamesPriceNotAcceptedError();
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
    return hidesNames((await this.deps.rules.getResolvedForProject({ projectId })).pii);
  }

  /** Whether the price is on offer and not accepted; never where LangWatch pays. */
  async #isPriceOpen({ organizationId }: { organizationId: string }): Promise<boolean> {
    const isOffered = await this.deps.featureFlags.isEnabled(PII_REDACTION_MODEL_FLAG, {
      kind: "organization",
      organizationId,
    });
    if (!isOffered) return false;
    const { state } = await this.deps.financing.stateOf({ organizationId });
    return state === "none" && !(await this.deps.acceptance.isAccepted({ organizationId }));
  }
}

function isRuleAt({ rule, target }: { rule: DataPrivacyPolicy; target: RuleTarget }): boolean {
  return (
    rule.scopeType === target.scope.scopeType &&
    rule.scopeId === target.scope.scopeId &&
    rule.personalOnly === target.personalOnly
  );
}
