/**
 * Whether an organization ran PII evaluators or guardrails before they needed a payer.
 * Spec: modules/data-privacy/specs/pii-existing-checks-keep-running.feature
 */
import { piiChecksPayerSince } from "@langwatch/data-privacy-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";

import type { PiiRedactionOutcomeRepository } from "../repositories/pii-redaction-outcome.repository.ts";
import { PII_CHECKS_EXISTING_FLAG } from "../rules/pii-redaction-model.rules.ts";
import type { DataPrivacyProjectScopeService } from "./data-privacy-project-scope.service.ts";
import { ProjectLookupCacheService } from "./project-lookup-cache.service.ts";

/** Each project is read once a minute, and only when one of its checks is refused. */
const EXISTING_TTL_MS = 60_000;

type ExistingChecksDependencies = {
  scopes: Pick<DataPrivacyProjectScopeService, "getScopeFacts">;
  usage: Pick<PiiRedactionOutcomeRepository, "sumCheckCharacters">;
  featureFlags: Pick<FeatureFlagApi, "resolveEnabledState">;
  now?: () => number;
};

export class PiiExistingChecksService {
  static create(deps: ExistingChecksDependencies): PiiExistingChecksService {
    return new PiiExistingChecksService(deps);
  }

  readonly #ran: ProjectLookupCacheService<boolean>;

  private constructor(private readonly deps: ExistingChecksDependencies) {
    this.#ran = ProjectLookupCacheService.create({ ttlMs: EXISTING_TTL_MS, now: deps.now });
  }

  ranBeforePayer({ projectId }: { projectId: string }): Promise<boolean> {
    return this.#ran.get(projectId, () => this.#read({ projectId }));
  }

  async #read({ projectId }: { projectId: string }): Promise<boolean> {
    const until = piiChecksPayerSince();
    if (!Number.isFinite(until)) return true;
    const { organizationId } = await this.deps.scopes.getScopeFacts({ projectId });
    const { evaluatorCharacters, guardrailCharacters } = await this.deps.usage.sumCheckCharacters({
      organizationId,
      since: 0,
      until,
    });
    if (evaluatorCharacters + guardrailCharacters > 0) return true;
    const named = await this.deps.featureFlags.resolveEnabledState(PII_CHECKS_EXISTING_FLAG, {
      kind: "organization",
      organizationId,
    });
    return named !== "off";
  }
}
