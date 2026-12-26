/**
 * What an organization's PII checks may cost it: its admins' acceptances, what staff set, and
 * whether the month's maximum paused them.
 * Spec: modules/data-privacy/specs/pii-checks-monthly-maximum.feature
 */
import {
  type PiiCheckTerms,
  type PiiCheckTermsWrite,
  PiiChecksPriceAdminOnlyError,
  PiiChecksPriceAlreadyAcceptedError,
  PiiModelPlanRequiredError,
} from "@langwatch/data-privacy-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { createLogger } from "@langwatch/observability";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { nowInstant } from "@langwatch/time";

import type { PiiModelFinancingRepository } from "../repositories/pii-model-financing.repository.ts";
import type { PiiRedactionOutcomeRepository } from "../repositories/pii-redaction-outcome.repository.ts";
import {
  checkMarksOf,
  checksAlertOf,
  type StoredCheckTerms,
  storedCheckTermsOf,
} from "../rules/pii-check-terms.rules.ts";
import { nextUtcMonthStartOf, utcMonthStartOf } from "../rules/pii-model-financing.rules.ts";
import { failureName } from "../rules/pii-redaction-model.rules.ts";
import { piiRedactionPriceNanoUsd } from "../rules/pii-redaction-spend.rules.ts";
import type { DataPrivacyPermissionsService } from "./data-privacy-permissions.service.ts";
import type { DataPrivacyProjectScopeService } from "./data-privacy-project-scope.service.ts";
import {
  type AcceptanceBilling,
  PiiAcceptanceChargeService,
} from "./pii-acceptance-charge.service.ts";
import type { PiiCheckNoticesService } from "./pii-check-notices.service.ts";
import { ProjectLookupCacheService } from "./project-lookup-cache.service.ts";

const logger = createLogger("langwatch:data-privacy:pii-check-terms");

/** Each organization's state is read once a minute, so checks overshoot by about that much. */
const STATE_TTL_MS = 60_000;

const LICENSED: PiiCheckTerms = {
  terms: { kind: "licensed" },
  monthlyMaximumNanoUsd: null,
  usedNanoUsd: null,
  pausedUntil: null,
};

/** How an organization's checks stand now. */
export type PiiCheckState = Readonly<{
  terms: StoredCheckTerms["terms"]["kind"];
  /** An admin accepted the price for checks alone, which also covers a financed organization's. */
  checksPriceAccepted: boolean;
  paused: boolean;
}>;

/** One UTC month's checks: named, as a read can end after the month it was asked for. */
type CheckUse = Readonly<{ monthStart: number; usedNanoUsd: number; guardrails: boolean }>;
type ReadTerms = StoredCheckTerms & Readonly<{ checksPriceAccepted: boolean }>;

type CheckTermsDependencies = {
  organizations: Pick<OrganizationApi, "getPiiPriceAcceptances" | "recordPiiChecksPriceAcceptance">;
  repository: Pick<
    PiiModelFinancingRepository,
    "getCheckMarks" | "setCheckMarks" | "clearChecksNotice"
  >;
  usage: Pick<PiiRedactionOutcomeRepository, "sumCheckCharacters">;
  scopes: Pick<DataPrivacyProjectScopeService, "getScopeFacts">;
  permissions: Pick<DataPrivacyPermissionsService, "canManageOrganization">;
  entitlements: Pick<EntitlementApi, "getActivePlan">;
  billing: AcceptanceBilling;
  notices: Pick<PiiCheckNoticesService, "tell">;
  /** Self-hosted, the model comes with the Enterprise licence: no price and no maximum. */
  selfHosted: boolean;
  now: () => number;
};

export class PiiCheckTermsService {
  static create(
    input: Omit<CheckTermsDependencies, "now"> & { now?: () => number },
  ): PiiCheckTermsService {
    return new PiiCheckTermsService({
      ...input,
      now: input.now ?? (() => nowInstant().epochMilliseconds),
    });
  }

  readonly #states: ProjectLookupCacheService<PiiCheckState>;
  readonly #charge: PiiAcceptanceChargeService;

  private constructor(private readonly deps: CheckTermsDependencies) {
    this.#states = ProjectLookupCacheService.create({ ttlMs: STATE_TTL_MS, now: deps.now });
    this.#charge = PiiAcceptanceChargeService.create({ billing: deps.billing });
  }

  /** The state a check is routed by; throws when the terms cannot be read. Cloud only. */
  stateOf({ organizationId }: { organizationId: string }): Promise<PiiCheckState> {
    // Kept per month, so a pause ends with its month and not up to a minute later.
    const key = `${organizationId}:${utcMonthStartOf(this.deps.now())}`;
    return this.#states.get(key, () => this.#readState({ organizationId }));
  }

  async describe({ projectId }: { projectId: string }): Promise<PiiCheckTerms> {
    if (this.deps.selfHosted) return LICENSED;
    const { organizationId } = await this.deps.scopes.getScopeFacts({ projectId });
    return this.#describe({ organizationId });
  }

  /** Read without the cache: a wrong yes or no would leave the caller's change in place. */
  async isLeftOn({ projectId }: { projectId: string }): Promise<boolean> {
    if (this.deps.selfHosted) return false;
    const { organizationId } = await this.deps.scopes.getScopeFacts({ projectId });
    const { terms } = await this.#termsOf({ organizationId });
    return terms.kind !== "not_accepted";
  }

  /** An admin's acceptance for checks alone; refused before anything is saved. */
  async accept({
    projectId,
    userId,
  }: {
    projectId: string;
    userId: string | null;
  }): Promise<PiiCheckTerms> {
    if (this.deps.selfHosted) return LICENSED;
    const { organizationId } = await this.deps.scopes.getScopeFacts({ projectId });
    if (
      userId === null ||
      !(await this.deps.permissions.canManageOrganization({ userId, organizationId }))
    ) {
      throw new PiiChecksPriceAdminOnlyError();
    }
    const { checksPriceAccepted } = await this.#termsOf({ organizationId });
    if (checksPriceAccepted) return this.#describe({ organizationId });
    const plan = await this.deps.entitlements.getActivePlan({ organizationId });
    if (plan.free) throw new PiiModelPlanRequiredError({ selfHosted: false });
    await this.#charge.assertChargeable({ organizationId });
    await this.#recordFirstPrice({
      organizationId,
      record: () =>
        this.deps.organizations.recordPiiChecksPriceAcceptance({ organizationId, userId }),
    });
    return this.#describe({ organizationId });
  }

  /**
   * Records the acceptance for the whole organization, which covers checks. One that ends free
   * checks, or the first price of all, leaves a maximum with notices of its own.
   */
  async acceptOrganizationPrice({
    organizationId,
    record,
  }: {
    organizationId: string;
    record: () => Promise<void>;
  }): Promise<void> {
    if (this.deps.selfHosted) return record();
    const { terms } = await this.#termsOf({ organizationId });
    if (terms.kind === "charged") return record();
    await this.#recordFirstPrice({ organizationId, record });
  }

  /** Notices first: a failure there saves no acceptance, so accepting again does all of it. */
  async #recordFirstPrice({
    organizationId,
    record,
  }: {
    organizationId: string;
    record: () => Promise<void>;
  }): Promise<void> {
    await this.deps.repository.clearChecksNotice({ organizationId });
    await record();
    this.#states.clear();
  }

  /** What staff set, in place of what they set before. */
  async set(write: PiiCheckTermsWrite): Promise<PiiCheckTerms> {
    if (this.deps.selfHosted) return LICENSED;
    const { organizationId } = write;
    if (write.kind === "kept_free") {
      const { terms } = await this.#termsOf({ organizationId });
      if (terms.kind === "charged") throw new PiiChecksPriceAlreadyAcceptedError();
    }
    await this.deps.repository.setCheckMarks({ organizationId, marks: checkMarksOf(write) });
    return this.#changed({ organizationId });
  }

  /** After a write: a new maximum is read at once here, and has notices of its own. */
  async #changed({ organizationId }: { organizationId: string }): Promise<PiiCheckTerms> {
    this.#states.clear();
    await this.deps.repository.clearChecksNotice({ organizationId });
    return this.#describe({ organizationId });
  }

  async #describe({ organizationId }: { organizationId: string }): Promise<PiiCheckTerms> {
    const [{ terms, maximumNanoUsd }, use] = await Promise.all([
      this.#termsOf({ organizationId }),
      this.#useOf({ organizationId }),
    ]);
    const paused = use && use.usedNanoUsd >= maximumNanoUsd;
    return {
      terms,
      monthlyMaximumNanoUsd: maximumNanoUsd,
      usedNanoUsd: use?.usedNanoUsd ?? null,
      pausedUntil: paused ? nextUtcMonthStartOf(use.monthStart) : null,
    };
  }

  async #readState({ organizationId }: { organizationId: string }): Promise<PiiCheckState> {
    const [{ terms, maximumNanoUsd, checksPriceAccepted }, use] = await Promise.all([
      this.#termsOf({ organizationId }),
      this.#useOf({ organizationId }),
    ]);
    const alert = use ? checksAlertOf({ usedNanoUsd: use.usedNanoUsd, maximumNanoUsd }) : "none";
    if (use && alert !== "none") {
      // Never throws, and no check waits for it.
      void this.deps.notices.tell({
        organizationId,
        alert,
        maximumNanoUsd,
        charged: terms.kind === "charged",
        ...use,
      });
    }
    return { terms: terms.kind, checksPriceAccepted, paused: alert === "maximum" };
  }

  async #termsOf({ organizationId }: { organizationId: string }): Promise<ReadTerms> {
    const [acceptances, marks] = await Promise.all([
      this.deps.organizations.getPiiPriceAcceptances({ organizationId }),
      this.deps.repository.getCheckMarks({ organizationId }),
    ]);
    return {
      ...storedCheckTermsOf({ acceptances, marks }),
      checksPriceAccepted: acceptances.checksAcceptedAt !== null,
    };
  }

  /** This UTC month's checks at list price; undefined when unread, which pauses nothing. */
  async #useOf({ organizationId }: { organizationId: string }): Promise<CheckUse | undefined> {
    const now = this.deps.now();
    const monthStart = utcMonthStartOf(now);
    try {
      const { characters, guardrailCharacters } = await this.deps.usage.sumCheckCharacters({
        organizationId,
        since: monthStart,
        until: now + 1,
      });
      return {
        monthStart,
        usedNanoUsd: piiRedactionPriceNanoUsd({ characters, free: false }),
        guardrails: guardrailCharacters > 0,
      };
    } catch (error) {
      logger.warn(
        { organizationId, reason: failureName(error) },
        "could not read this month's PII checks; they run without a maximum",
      );
      return undefined;
    }
  }
}
