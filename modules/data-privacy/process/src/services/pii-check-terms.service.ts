/**
 * What an organization's PII checks may cost it: the accepted prices, what staff set, and whether
 * the month's maximum paused them.
 * Spec: modules/data-privacy/specs/pii-checks-monthly-maximum.feature
 */
import {
  type PiiCheckTerms,
  type PiiCheckTermsWrite,
  PII_CHECKS_DEFAULT_MAXIMUM_NANO_USD,
  PiiCheckTermsUnreadError,
  PiiChecksPriceAdminOnlyError,
  PiiChecksPriceAlreadyAcceptedError,
  PiiModelPlanRequiredError,
} from "@langwatch/data-privacy-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { HandledError } from "@langwatch/handled-error";
import { createLogger } from "@langwatch/observability";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { nowInstant } from "@langwatch/time";

import type { PiiModelFinancingRepository } from "../repositories/pii-model-financing.repository.ts";
import type { PiiRedactionOutcomeRepository } from "../repositories/pii-redaction-outcome.repository.ts";
import {
  checkMarksOf,
  checksAlertOf,
  isAcceptedByAdmin,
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
  /** The price for checks alone is accepted, which also covers a financed organization's. */
  checksPriceAccepted: boolean;
  paused: boolean;
}>;

/** One UTC month's checks: named, as a read can end after the month it was asked for. */
type CheckUse = Readonly<{ monthStart: number; usedNanoUsd: number; guardrails: boolean }>;
type ReadTerms = StoredCheckTerms &
  Readonly<{
    checksPriceAccepted: boolean;
    checksSetByStaff: boolean;
    /** An admin's own yes, to either price; a charge staff set is not one. */
    acceptedByAdmin: boolean;
  }>;

type CheckTermsDependencies = {
  organizations: Pick<
    OrganizationApi,
    | "getPiiPriceAcceptances"
    | "recordPiiChecksPriceAcceptance"
    | "recordPiiChecksStaffCharge"
    | "withdrawPiiChecksStaffCharge"
  >;
  repository: Pick<PiiModelFinancingRepository, "getCheckMarks" | "setCheckMarks">;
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

  /** @throws PiiCheckTermsUnreadError when what is stored cannot be read. */
  async describe({ projectId }: { projectId: string }): Promise<PiiCheckTerms> {
    if (this.deps.selfHosted) return LICENSED;
    try {
      const { organizationId } = await this.deps.scopes.getScopeFacts({ projectId });
      return await this.#describe({ organizationId });
    } catch (error) {
      if (HandledError.isHandled(error)) throw error;
      throw new PiiCheckTermsUnreadError({ cause: error });
    }
  }

  /** Read without the cache: a wrong yes or no would leave the caller's change in place. */
  async isLeftOn({ projectId }: { projectId: string }): Promise<boolean> {
    if (this.deps.selfHosted) return false;
    const { organizationId } = await this.deps.scopes.getScopeFacts({ projectId });
    const { terms } = await this.#termsOf({ organizationId });
    return terms.kind !== "not_accepted";
  }

  /** An admin's acceptance for checks alone: saved once this returns, and not when it throws. */
  async accept({ projectId, userId }: { projectId: string; userId: string | null }): Promise<void> {
    if (this.deps.selfHosted) return;
    const { organizationId } = await this.deps.scopes.getScopeFacts({ projectId });
    if (
      userId === null ||
      !(await this.deps.permissions.canManageOrganization({ userId, organizationId }))
    ) {
      throw new PiiChecksPriceAdminOnlyError();
    }
    const { checksPriceAccepted, checksSetByStaff } = await this.#termsOf({ organizationId });
    if (checksPriceAccepted && !checksSetByStaff) return;
    await this.#assertPayable({ organizationId, by: "admin" });
    await this.deps.organizations.recordPiiChecksPriceAcceptance({ organizationId, userId });
    this.forgetStates();
  }

  /** After a price or a maximum changed: the next check reads it, not up to a minute later. */
  forgetStates(): void {
    this.#states.clear();
  }

  /** What staff set, in place of what they set before. */
  async set(write: PiiCheckTermsWrite): Promise<PiiCheckTerms> {
    if (this.deps.selfHosted) return LICENSED;
    const { organizationId } = write;
    const { terms, acceptedByAdmin } = await this.#termsOf({ organizationId });
    if (write.kind === "kept_free" && acceptedByAdmin) {
      throw new PiiChecksPriceAlreadyAcceptedError();
    }
    const starts = write.kind === "charged" && terms.kind !== "charged";
    if (starts) await this.#assertPayable({ organizationId, by: "staff" });
    try {
      if (starts) return await this.#startCharge(write);
      await this.#save(write);
    } finally {
      this.forgetStates();
    }
    return this.#describe({ organizationId });
  }

  /**
   * The charge and the marks are two modules' rows. Both marks stand while the charge changes, and
   * it decides which one counts, so stopped at any write nobody is charged up to an amount staff
   * did not set. The same call again completes it.
   */
  async #save(write: PiiCheckTermsWrite): Promise<void> {
    const { organizationId, kind } = write;
    const { organizations, repository } = this.deps;
    const marks = checkMarksOf(write);
    if (kind === "kept_free") {
      const { maximumNanoUsd } = await repository.getCheckMarks({ organizationId });
      await repository.setCheckMarks({ organizationId, marks: { ...marks, maximumNanoUsd } });
    }
    if (kind === "kept_free" || kind === "none") {
      await organizations.withdrawPiiChecksStaffCharge({ organizationId });
    }
    await repository.setCheckMarks({ organizationId, marks });
  }

  /**
   * The amount first, then the charge, which switches to it. Once the charge is recorded this no
   * longer throws: an error would read as if nobody were charged.
   */
  async #startCharge(write: PiiCheckTermsWrite): Promise<PiiCheckTerms> {
    const { organizationId } = write;
    const { organizations, repository } = this.deps;
    const marks = checkMarksOf(write);
    const { freeMonthlyNanoUsd } = await repository.getCheckMarks({ organizationId });
    await repository.setCheckMarks({ organizationId, marks: { ...marks, freeMonthlyNanoUsd } });
    await organizations.recordPiiChecksStaffCharge({ organizationId });
    const since = this.deps.now();
    if (freeMonthlyNanoUsd !== null) {
      // The free amount no longer counts beside a charge, and the next change replaces it.
      await repository.setCheckMarks({ organizationId, marks }).catch((error: unknown) => {
        const reason = failureName(error);
        logger.warn({ organizationId, reason }, "a charged organization keeps its free amount");
      });
    }
    return this.#describe({ organizationId }).catch((error: unknown) => {
      const reason = failureName(error);
      logger.warn({ organizationId, reason }, "charged, but its terms could not be read back");
      return {
        terms: { kind: "charged", by: "staff", since },
        monthlyMaximumNanoUsd: marks.maximumNanoUsd ?? PII_CHECKS_DEFAULT_MAXIMUM_NANO_USD,
        usedNanoUsd: null,
        pausedUntil: null,
      };
    });
  }

  /** A price nobody could bill is refused before anything is saved. */
  async #assertPayable({
    organizationId,
    by,
  }: {
    organizationId: string;
    by: "admin" | "staff";
  }): Promise<void> {
    const plan = await this.deps.entitlements.getActivePlan({ organizationId });
    if (plan.free) throw new PiiModelPlanRequiredError({ selfHosted: false });
    await this.#charge.assertChargeable({ organizationId, by });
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
      checksSetByStaff: acceptances.checksSetByStaff,
      acceptedByAdmin: isAcceptedByAdmin(acceptances),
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
