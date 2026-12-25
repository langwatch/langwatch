/**
 * Where a strict batch of a project goes: the PII redaction model, priced or not, or Presidio,
 * and why. Spec: modules/data-privacy/specs/span-pii-redaction.feature, strict-from-credits.feature
 */
import { type EntitlementApi, isEnterpriseTier } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createLogger } from "@langwatch/observability";
import type { OrganizationApi } from "@langwatch/organization-contract";

import {
  failureName,
  PII_REDACTION_MODEL_FLAG,
  PII_REDACTION_MODEL_FREE_FLAG,
} from "../rules/pii-redaction-model.rules.ts";
import type { DataPrivacyProjectScopeService } from "./data-privacy-project-scope.service.ts";
import type { PiiRedactionPayerService } from "./pii-redaction-payer.service.ts";
import type {
  PiiStrictFreeAllowanceCap,
  PiiStrictFreeAllowanceService,
} from "./pii-strict-free-allowance.service.ts";
import type { PresidioRedactionService } from "./presidio-redaction.service.ts";
import { ProjectLookupCacheService } from "./project-lookup-cache.service.ts";

const logger = createLogger("langwatch:data-privacy:pii-redaction-model");

/**
 * A project's organization, and its licence self-hosted or its free-list entry and acceptance on
 * Cloud, is read once per minute.
 */
const ORGANIZATION_TTL_MS = 60_000;

/**
 * Where a batch goes: the model, priced or not, Presidio, or Presidio for a reason it counts:
 * self-hosted without the licence, Cloud at a price no organization admin accepted, or Cloud
 * with credits released and nobody paying (ADR-250).
 */
type Refused = Readonly<{ organizationId: string; firstInAMinute: boolean }>;
type PiiRedactionModelRouting =
  | Readonly<{ kind: "model"; organizationId: string; priced: boolean }>
  | Readonly<{ kind: "presidio" }>
  | (Refused & Readonly<{ kind: "not_licensed" }>)
  | (Refused & Readonly<{ kind: "not_accepted" }>)
  | (Refused & Readonly<{ kind: "no_credits" }>)
  /** Cloud, a free organization whose Strict free allowance is used (ADR 002). */
  | (Refused & Readonly<{ kind: "free_allowance_used" }>)
  /** A read failed: Presidio, counted by the caller, tallied when the organization was read. */
  | Readonly<{ kind: "routing_error"; organizationId: string | undefined }>;

/** Where an evaluator or guardrail check goes (ADR-213). */
export type EvaluationRouting =
  | Readonly<{ kind: "model"; organizationId: string; priced: boolean }>
  | Readonly<{ kind: "plan_required"; organizationId: string }>
  | Readonly<{ kind: "not_configured" }>
  | Readonly<{ kind: "routing_error" }>;

type RoutingDependencies = {
  model: Pick<PresidioRedactionService, "isConfigured">;
  featureFlags: FeatureFlagApi;
  /** Whether an organization admin accepted the model's price, which Cloud needs (ADR-201). */
  organizations: Pick<OrganizationApi, "isPiiRedactionModelAccepted">;
  scopes: DataPrivacyProjectScopeService;
  /** Self-hosted, the model comes with the Enterprise license; Cloud prices it. */
  selfHosted: boolean;
  entitlements: Pick<EntitlementApi, "getActivePlan">;
  /** Whether a free organization's priced Strict may still run (ADR 002). */
  allowance: Pick<PiiStrictFreeAllowanceService, "capOf">;
  /** Who pays for a priced Strict batch once credits are released (ADR-250). */
  payers: Pick<PiiRedactionPayerService, "paymentOf">;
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
  /** Each organization's Strict free allowance cap, keyed by organization id; Cloud only. */
  readonly #caps: ProjectLookupCacheService<PiiStrictFreeAllowanceCap>;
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
    // Allowance left is read per batch, so the batch after the crossing one is capped (ADR 002).
    this.#caps = ProjectLookupCacheService.create<PiiStrictFreeAllowanceCap>({
      ttlMs: ORGANIZATION_TTL_MS,
      now: deps.now,
      keeps: (cap) => cap !== "allowance_left",
    });
  }

  /**
   * Where the project's batches go. Configured first, so a deployment naming no model never asks
   * the flag or the database; then the flag, so an off flag reads nothing else; then the licence
   * self-hosted, or the free list and the acceptance on Cloud.
   */
  async routingOf({ projectId }: { projectId: string }): Promise<PiiRedactionModelRouting> {
    let organizationId: string | undefined;
    try {
      if (!(await this.deps.model.isConfigured())) return { kind: "presidio" };

      organizationId = await this.#organizationOf({ projectId });
      const routed = await this.deps.featureFlags.isEnabled(PII_REDACTION_MODEL_FLAG, {
        kind: "project",
        projectId,
        organizationId,
      });
      if (!routed) return { kind: "presidio" };
      if (!this.deps.selfHosted) return await this.#cloudRoutingOf({ organizationId });

      const { licensed, firstInAMinute } = await this.#licenceOf({ organizationId });
      return licensed
        ? { kind: "model", organizationId, priced: false }
        : { kind: "not_licensed", organizationId, firstInAMinute };
    } catch (error) {
      logger.warn(
        { projectId, reason: failureName(error) },
        "PII redaction model routing could not be decided; using Presidio",
      );
      return { kind: "routing_error", organizationId };
    }
  }

  /**
   * Whether the project's organization has the model flag on, for counting only: never logs and
   * never reads the licence, free list or acceptance, so no once-a-minute usage line is taken.
   * A failed read throws to the caller.
   */
  async flagOf({
    projectId,
  }: {
    projectId: string;
  }): Promise<Readonly<{ kind: "on"; organizationId: string }> | Readonly<{ kind: "off" }>> {
    if (!(await this.deps.model.isConfigured())) return { kind: "off" };
    const organizationId = await this.#organizationOf({ projectId });
    const routed = await this.deps.featureFlags.isEnabled(PII_REDACTION_MODEL_FLAG, {
      kind: "project",
      projectId,
      organizationId,
    });
    return routed ? { kind: "on", organizationId } : { kind: "off" };
  }

  /**
   * Cloud: the free list reaches the model unpriced; an admin's acceptance priced when someone
   * pays (ADR-250), else while a free organization has allowance left (ADR 002); else Presidio.
   * Read once: priced as routed, never by a later read (ADR-201). A failed payer read throws.
   */
  async #cloudRoutingOf({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<PiiRedactionModelRouting> {
    if (await this.#isFreeListed({ organizationId }))
      return { kind: "model", organizationId, priced: false };

    let firstInAMinute = false;
    const accepted = await this.#acceptances.get(organizationId, () => {
      firstInAMinute = true;
      return this.deps.organizations.isPiiRedactionModelAccepted({ organizationId });
    });
    if (!accepted) return { kind: "not_accepted", organizationId, firstInAMinute };

    const payment = await this.deps.payers.paymentOf({ organizationId });
    if (payment.kind === "paid") return { kind: "model", organizationId, priced: true };
    // An unknown payer is never free (ADR-250 decision 8), so only `none` reaches the allowance.
    if (payment.kind === "unpaid" && payment.payer !== "none") {
      return { kind: "no_credits", organizationId, firstInAMinute: payment.firstInAMinute };
    }

    let capRead = false;
    const cap = await this.#caps.get(organizationId, () => {
      capRead = true;
      return this.deps.allowance.capOf({ organizationId });
    });
    if (payment.kind === "unpaid") {
      return cap === "allowance_left"
        ? { kind: "model", organizationId, priced: true }
        : { kind: "no_credits", organizationId, firstInAMinute: payment.firstInAMinute };
    }
    return cap === "allowance_used"
      ? { kind: "free_allowance_used", organizationId, firstInAMinute: capRead }
      : { kind: "model", organizationId, priced: true };
  }

  /**
   * Where an evaluator or guardrail check goes (ADR-213): the model, unpriced for a free-listed
   * organization on Cloud or a licensed one self-hosted, priced for a paid one on Cloud. Every
   * other organization is refused by plan; a failed read is `routing_error`.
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
      if (await this.#isFreeListed({ organizationId })) {
        return { kind: "model", organizationId, priced: false };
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

  /** Whether the organization pays nothing for the model, on any plan; Cloud only. */
  #isFreeListed({ organizationId }: { organizationId: string }): Promise<boolean> {
    return this.#free.get(organizationId, () =>
      this.deps.featureFlags.isEnabled(PII_REDACTION_MODEL_FREE_FLAG, {
        kind: "organization",
        organizationId,
      }),
    );
  }

  /** Whether the organization holds an Enterprise licence, and whether this read asked for it. */
  async #licenceOf({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<{ licensed: boolean; firstInAMinute: boolean }> {
    let firstInAMinute = false;
    const licensed = await this.#licences.get(organizationId, async () => {
      firstInAMinute = true;
      const plan = await this.deps.entitlements.getActivePlan({ organizationId });
      return isEnterpriseTier(plan.type);
    });
    return { licensed, firstInAMinute };
  }

  #organizationOf({ projectId }: { projectId: string }): Promise<string> {
    return this.#organizations.get(projectId, async () => {
      const { organizationId } = await this.deps.scopes.getScopeFacts({ projectId });
      return organizationId;
    });
  }
}
