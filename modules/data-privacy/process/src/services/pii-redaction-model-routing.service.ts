/**
 * Whether a Strict batch of a project may go to the PII redaction model, priced or not, and why
 * not. Spec: modules/data-privacy/specs/span-pii-redaction.feature
 */
import { type EntitlementApi, isEnterpriseTier } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createLogger } from "@langwatch/observability";
import type { OrganizationApi } from "@langwatch/organization-contract";

import { failureName, PII_REDACTION_MODEL_FREE_FLAG } from "../rules/pii-redaction-model.rules.ts";
import type { DataPrivacyProjectScopeService } from "./data-privacy-project-scope.service.ts";
import type { PiiModelExchangeService } from "./pii-model-exchange.service.ts";
import { ProjectLookupCacheService } from "./project-lookup-cache.service.ts";

const logger = createLogger("langwatch:data-privacy:pii-redaction-model");

/**
 * A project's organization, and its licence self-hosted or its free-list entry and acceptance on
 * Cloud, is read once per minute.
 */
const ORGANIZATION_TTL_MS = 60_000;

/**
 * Where a Strict batch goes: the model, priced or not, or refused: no model on the deployment,
 * self-hosted without the licence, Cloud at a price no organization admin accepted, or a read
 * that failed. A refused batch fails its redaction step; nothing else analyses it.
 */
type PiiRedactionModelRouting =
  | Readonly<{ kind: "model"; organizationId: string; priced: boolean }>
  | Readonly<{
      kind: "refused";
      reason: "not_configured" | "not_licensed" | "not_accepted" | "routing_error";
      organizationId?: string;
    }>;

/** Where an evaluator or guardrail check goes (ADR-211). */
export type EvaluationRouting =
  | Readonly<{ kind: "model"; organizationId: string; priced: boolean }>
  | Readonly<{ kind: "plan_required"; organizationId: string }>
  | Readonly<{ kind: "not_configured" }>
  | Readonly<{ kind: "routing_error" }>;

type RoutingDependencies = {
  model: Pick<PiiModelExchangeService, "isConfigured">;
  featureFlags: FeatureFlagApi;
  /** Whether an organization admin accepted the model's price, which Cloud needs (ADR-201). */
  organizations: Pick<OrganizationApi, "isPiiRedactionModelAccepted">;
  scopes: DataPrivacyProjectScopeService;
  /** Self-hosted, the model comes with the Enterprise license; Cloud prices it. */
  selfHosted: boolean;
  entitlements: Pick<EntitlementApi, "getActivePlan">;
  now: () => number;
};

export class PiiRedactionModelRoutingService {
  static create(input: RoutingDependencies): PiiRedactionModelRoutingService {
    return new PiiRedactionModelRoutingService(input);
  }

  /** Each project's organization; concurrent batches of one project share one read. */
  readonly #organizations: ProjectLookupCacheService<string>;
  /** Each organization's Enterprise licence, keyed by organization id; self-hosted only. */
  readonly #licences: ProjectLookupCacheService<boolean>;
  /** Each organization's free-list entry, keyed by organization id; Cloud only. */
  readonly #free: ProjectLookupCacheService<boolean>;
  /** Whether each organization accepted the model's price, keyed by organization id; Cloud only. */
  readonly #acceptances: ProjectLookupCacheService<boolean>;
  /** Whether each organization is on a paid plan, keyed by organization id; Cloud evaluations. */
  readonly #paid: ProjectLookupCacheService<boolean>;
  private readonly deps: RoutingDependencies;

  private constructor(deps: RoutingDependencies) {
    this.deps = deps;
    const cache = <T>() =>
      ProjectLookupCacheService.create<T>({ ttlMs: ORGANIZATION_TTL_MS, now: deps.now });
    this.#organizations = cache<string>();
    this.#licences = cache<boolean>();
    this.#free = cache<boolean>();
    this.#acceptances = cache<boolean>();
    this.#paid = cache<boolean>();
  }

  /**
   * Where the project's Strict batches go. Configured first, so a deployment naming no model never
   * asks the database; then the licence self-hosted, or the free list and the acceptance on Cloud.
   */
  async routingOf({ projectId }: { projectId: string }): Promise<PiiRedactionModelRouting> {
    try {
      if (!(await this.deps.model.isConfigured())) {
        return { kind: "refused", reason: "not_configured" };
      }

      const organizationId = await this.#organizationOf({ projectId });
      if (!this.deps.selfHosted) return await this.#cloudRoutingOf({ organizationId });

      const { licensed } = await this.#licenceOf({ organizationId });
      return licensed
        ? { kind: "model", organizationId, priced: false }
        : { kind: "refused", reason: "not_licensed", organizationId };
    } catch (error) {
      logger.warn(
        { projectId, reason: failureName(error) },
        "PII redaction model routing could not be decided",
      );
      return { kind: "refused", reason: "routing_error" };
    }
  }

  /**
   * Cloud: the free list reaches the model unpriced, an admin's acceptance priced, neither is
   * refused. Read once, here: a call is priced as it was routed and never by a read made after
   * it answered, so a free-list change during a call cannot price it (ADR-201).
   */
  async #cloudRoutingOf({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<PiiRedactionModelRouting> {
    const free = await this.#free.get(organizationId, () =>
      this.deps.featureFlags.isEnabled(PII_REDACTION_MODEL_FREE_FLAG, {
        kind: "organization",
        organizationId,
      }),
    );
    if (free) return { kind: "model", organizationId, priced: false };

    const accepted = await this.#acceptances.get(organizationId, () =>
      this.deps.organizations.isPiiRedactionModelAccepted({ organizationId }),
    );
    return accepted
      ? { kind: "model", organizationId, priced: true }
      : { kind: "refused", reason: "not_accepted", organizationId };
  }

  /**
   * Where an evaluator or guardrail check goes (ADR-211): the model for a paid organization on
   * Cloud, priced, or a licensed one self-hosted, unpriced; no flag, free list or acceptance.
   * Every other organization is refused by plan; a failed read is `routing_error`.
   */
  async evaluationRoutingOf({ projectId }: { projectId: string }): Promise<EvaluationRouting> {
    try {
      if (!(await this.deps.model.isConfigured())) return { kind: "not_configured" };
      const organizationId = await this.#organizationOf({ projectId });
      if (this.deps.selfHosted) {
        const { licensed } = await this.#licenceOf({ organizationId });
        return licensed
          ? { kind: "model", organizationId, priced: false }
          : { kind: "plan_required", organizationId };
      }
      const paid = await this.#paid.get(organizationId, async () => {
        const plan = await this.deps.entitlements.getActivePlan({ organizationId });
        return !plan.free;
      });
      return paid
        ? { kind: "model", organizationId, priced: true }
        : { kind: "plan_required", organizationId };
    } catch (error) {
      logger.warn(
        { projectId, reason: failureName(error) },
        "PII evaluation routing could not be decided",
      );
      return { kind: "routing_error" };
    }
  }

  /** Whether the organization holds an Enterprise licence. */
  async #licenceOf({ organizationId }: { organizationId: string }): Promise<{ licensed: boolean }> {
    const licensed = await this.#licences.get(organizationId, async () => {
      const plan = await this.deps.entitlements.getActivePlan({ organizationId });
      return isEnterpriseTier(plan.type);
    });
    return { licensed };
  }

  #organizationOf({ projectId }: { projectId: string }): Promise<string> {
    return this.#organizations.get(projectId, async () => {
      const { organizationId } = await this.deps.scopes.getScopeFacts({ projectId });
      return organizationId;
    });
  }
}
