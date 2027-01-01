/**
 * Which organizations LangWatch pays the PII model for, until an admin accepts paying or the
 * month's cost passes the cap. Spec: modules/data-privacy/specs/pii-model-financing.feature
 */
import {
  changesPiiSettings,
  type DataPrivacyConfig,
  type DataPrivacyScope,
  PII_FINANCING_ESTIMATE_DAYS,
  PII_FINANCING_MONTHLY_CAP_NANO_USD,
  PiiFinancingAcceptanceRequiredError,
  type PiiModelFinancing,
  type PiiModelKeptFree,
  type PiiModelKeptFreeWrite,
} from "@langwatch/data-privacy-contract";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type { PiiModelFinancingRepository } from "../repositories/pii-model-financing.repository.ts";
import type { PiiRedactionOutcomeRepository } from "../repositories/pii-redaction-outcome.repository.ts";
import {
  absorbedCostNanoUsd,
  alertDayOf,
  estimatedMonthlyPriceNanoUsd,
  financingAlertOf,
  type FinancingState,
  monthNameOf,
  nextUtcMonthStartOf,
  utcMinuteOf,
  utcMonthStartOf,
} from "../rules/pii-model-financing.rules.ts";
import {
  PII_CHECKS_NEED_PAYER_FLAG,
  PII_CHECKS_UNPAID_FLAG,
  PII_FINANCING_CAP_LIFTED_FLAG,
  PII_REDACTION_MODEL_FREE_FLAG,
} from "../rules/pii-redaction-model.rules.ts";
import type { DataPrivacyPermissionsService } from "./data-privacy-permissions.service.ts";
import type { DataPrivacyService } from "./data-privacy.service.ts";
import {
  type AcceptanceBilling,
  PiiAcceptanceChargeService,
} from "./pii-acceptance-charge.service.ts";
import type { PiiCheckTermsService } from "./pii-check-terms.service.ts";
import type { PiiRedactionModelAcceptanceService } from "./pii-redaction-model-acceptance.service.ts";
import { ProjectLookupCacheService } from "./project-lookup-cache.service.ts";

const logger = createLogger("langwatch:data-privacy:pii-model-financing");

/** Each organization's state is read once a minute, so a cap overshoots by about that much. */
const STATE_TTL_MS = 60_000;

const DAY_MS = 24 * 60 * 60 * 1000;

export type RuleTarget = Readonly<{
  organizationId: string;
  scope: DataPrivacyScope;
  personalOnly: boolean;
}>;

/** A rule's PII settings after a write, given its config before. */
export type PiiAfter = (stored: DataPrivacyConfig | undefined) => DataPrivacyConfig["pii"];

type FinancingAlert = Readonly<{
  organizationId: string;
  monthStart: number;
  spentNanoUsd: number;
  alert: "warning" | "cap";
}>;

type FinancingDependencies = {
  repository: PiiModelFinancingRepository;
  usage: Pick<PiiRedactionOutcomeRepository, "findModelDays">;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  billing: Pick<BillingApi, "noticePiiFinancingCapReached"> & AcceptanceBilling;
  acceptance: Pick<PiiRedactionModelAcceptanceService, "accept">;
  checkTerms: Pick<PiiCheckTermsService, "forgetStates">;
  permissions: Pick<DataPrivacyPermissionsService, "canManageOrganization">;
  rules: Pick<DataPrivacyService, "listOrganizationRules">;
  entitlements: Pick<EntitlementApi, "getActivePlan">;
  /** Self-hosted, LangWatch runs no model for the organization, so it pays for none. */
  selfHosted: boolean;
  now: () => number;
};

export class PiiModelFinancingService {
  static create(
    input: Omit<FinancingDependencies, "now"> & { now?: () => number },
  ): PiiModelFinancingService {
    return new PiiModelFinancingService({
      ...input,
      now: input.now ?? (() => nowInstant().epochMilliseconds),
    });
  }

  readonly #states: ProjectLookupCacheService<FinancingState>;
  readonly #charge: PiiAcceptanceChargeService;
  /** Organizations whose unsent notice could not be given back yet, by the day it is kept under. */
  readonly #unreleased = new Map<string, number>();

  private constructor(private readonly deps: FinancingDependencies) {
    this.#states = ProjectLookupCacheService.create({ ttlMs: STATE_TTL_MS, now: deps.now });
    this.#charge = PiiAcceptanceChargeService.create({ billing: deps.billing });
  }

  /** The organization's state, and whether this call is the one that read it this minute. */
  async stateOf({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<Readonly<{ state: FinancingState; firstInAMinute: boolean }>> {
    let firstInAMinute = false;
    const state = await this.#states.get(organizationId, () => {
      firstInAMinute = true;
      return this.#readState({ organizationId });
    });
    return { state, firstInAMinute };
  }

  async #readState({ organizationId }: { organizationId: string }): Promise<FinancingState> {
    const listed = await this.#listedState({ organizationId });
    if (listed !== "financed" && listed !== "kept_free") return listed;
    const now = this.deps.now();
    const monthStart = utcMonthStartOf(now);
    const days = await this.deps.usage.findModelDays({
      organizationId,
      since: monthStart,
      until: now + 1,
    });
    const spentNanoUsd = absorbedCostNanoUsd(days);
    const reached = financingAlertOf(spentNanoUsd);
    if (reached === "none") return "financed";
    const lifted = reached === "cap" && (await this.#isCapLifted({ organizationId }));
    const alert = lifted ? "warning" : reached;
    // Never throws, and nothing waits for Slack: the state is asked for on every trace and check.
    void this.#tellOperators({ organizationId, monthStart, spentNanoUsd, alert });
    return alert === "cap" ? "capped" : "financed";
  }

  /** Operators let one organization's check run past the cap; read again every minute. */
  #isCapLifted({ organizationId }: { organizationId: string }): Promise<boolean> {
    return this.deps.featureFlags.isEnabled(PII_FINANCING_CAP_LIFTED_FLAG, {
      kind: "organization",
      organizationId,
    });
  }

  /**
   * Staff keep the organization free, or stop: its admins change PII without being asked to pay,
   * under the same monthly cap. It says whether the free list, which it needs, has it too.
   */
  async setKeptFree({
    organizationId,
    keptFree,
  }: PiiModelKeptFreeWrite): Promise<PiiModelKeptFree> {
    await this.deps.repository.setKeptFree({ organizationId, keptFree });
    this.#states.clear();
    return { keptFree, onFreeList: await this.#isOnFreeList({ organizationId }) };
  }

  async #isOnFreeList({ organizationId }: { organizationId: string }): Promise<boolean> {
    if (this.deps.selfHosted) return false;
    return this.deps.featureFlags.isEnabled(PII_REDACTION_MODEL_FREE_FLAG, {
      kind: "organization",
      organizationId,
    });
  }

  /** Whether LangWatch pays at all, before the month's cost is looked at. */
  async #listedState({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<"none" | "financed" | "kept_free" | "ended"> {
    if (!(await this.#isOnFreeList({ organizationId }))) return "none";
    const { ended, keptFree } = await this.deps.repository.getTerms({ organizationId });
    if (keptFree) return "kept_free";
    return ended ? "ended" : "financed";
  }

  /** Each alert goes out once a month; one that did not is given back and tried again. */
  async #tellOperators({
    organizationId,
    monthStart,
    spentNanoUsd,
    alert,
  }: FinancingAlert): Promise<void> {
    const noticeDay = alertDayOf({ monthStart, alert });
    try {
      await this.#releaseUnsent({ organizationId });
      const claimed = await this.deps.repository.claimCapNotice({ organizationId, noticeDay });
      if (!claimed) return;
      const sent = await this.#sendNotice({ organizationId, monthStart, spentNanoUsd, alert });
      if (sent) return;
      this.#unreleased.set(organizationId, noticeDay);
      await this.#releaseUnsent({ organizationId });
    } catch (error) {
      logger.error({ organizationId, error }, "could not record the PII financing cap notice");
    }
  }

  async #releaseUnsent({ organizationId }: { organizationId: string }): Promise<void> {
    const noticeDay = this.#unreleased.get(organizationId);
    if (noticeDay === undefined) return;
    await this.deps.repository.releaseCapNotice({ organizationId, noticeDay });
    this.#unreleased.delete(organizationId);
  }

  async #sendNotice({
    organizationId,
    monthStart,
    spentNanoUsd,
    alert,
  }: FinancingAlert): Promise<boolean> {
    try {
      return await this.deps.billing.noticePiiFinancingCapReached({
        organizationId,
        alert,
        at: utcMinuteOf(this.deps.now()),
        month: monthNameOf(monthStart),
        spentNanoUsd,
        capNanoUsd: PII_FINANCING_MONTHLY_CAP_NANO_USD,
      });
    } catch (error) {
      logger.error({ organizationId, error }, "the PII financing cap notice was not sent");
      return false;
    }
  }

  /** What the settings page needs to ask an admin with, or to know it need not ask. */
  async describe({
    organizationId,
    canAccept,
  }: {
    organizationId: string;
    canAccept: boolean;
  }): Promise<PiiModelFinancing> {
    const kind = await this.#listedState({ organizationId });
    if (kind === "none" || kind === "ended") return { kind };
    const [checksNeedPayer, stoppedUntil] = await Promise.all([
      this.#checksNeedPayer({ organizationId }),
      this.#stoppedUntil({ organizationId }),
    ]);
    if (kind === "kept_free") return { kind, checksNeedPayer, stoppedUntil };
    const now = this.deps.now();
    const [days, checksNeedPlan] = await Promise.all([
      this.deps.usage.findModelDays({
        organizationId,
        since: now - PII_FINANCING_ESTIMATE_DAYS * DAY_MS,
        until: now + 1,
      }),
      this.isOnFreePlan({ organizationId }),
    ]);
    const estimate = estimatedMonthlyPriceNanoUsd({ days, now });
    return {
      kind,
      estimatedMonthlyNanoUsd: estimate > 0 ? estimate : null,
      canAccept,
      checksNeedPayer,
      checksNeedPlan,
      stoppedUntil,
    };
  }

  /** When a check the cap stopped runs again, by the same state traces are routed by. */
  async #stoppedUntil({ organizationId }: { organizationId: string }): Promise<number | null> {
    const { state } = await this.stateOf({ organizationId });
    return state === "capped" ? nextUtcMonthStartOf(this.deps.now()) : null;
  }

  /** Whether its evaluators, guardrails and API calls are refused while LangWatch pays. */
  async #checksNeedPayer({ organizationId }: { organizationId: string }): Promise<boolean> {
    const organization = { kind: "organization", organizationId } as const;
    const [needed, exempt] = await Promise.all([
      this.deps.featureFlags.isEnabled(PII_CHECKS_NEED_PAYER_FLAG, organization),
      this.deps.featureFlags.isEnabled(PII_CHECKS_UNPAID_FLAG, organization),
    ]);
    return needed && !exempt;
  }

  /** A plan that cannot be read counts as paid: the page opens, no paying customer is refused. */
  async isOnFreePlan({ organizationId }: { organizationId: string }): Promise<boolean> {
    try {
      const plan = await this.deps.entitlements.getActivePlan({ organizationId });
      return plan.free;
    } catch (error) {
      logger.warn({ organizationId, error }, "could not read the plan; it counts as paid");
      return false;
    }
  }

  /**
   * Writes one rule; `piiAfter` answers its PII settings after. On a financed organization a PII
   * change needs an admin's acceptance, kept once the write went through (saving again finishes a
   * failed record). An acceptance no bill can charge is refused before the write.
   */
  async writeRule<Written>({
    target,
    piiAfter,
    userId,
    acceptPaidPii,
    write,
  }: {
    target: RuleTarget;
    piiAfter: PiiAfter;
    /** Who is asking; null for an API key, which cannot accept. */
    userId: string | null;
    acceptPaidPii: boolean | undefined;
    write: () => Promise<Written>;
  }): Promise<Written> {
    const { organizationId } = target;
    if ((await this.#listedState({ organizationId })) !== "financed") return write();
    const changes = await this.#changesPii({ target, piiAfter });
    const accepted =
      acceptPaidPii === true &&
      userId !== null &&
      (await this.deps.permissions.canManageOrganization({ userId, organizationId }));
    if (!accepted) {
      if (changes) throw new PiiFinancingAcceptanceRequiredError();
      return write();
    }

    await this.#charge.assertChargeable({ organizationId, by: "admin" });
    const written = await write();
    await this.#acceptAndEnd({ organizationId, userId });
    return written;
  }

  /**
   * An organization admin's acceptance with no settings change; the door authorized them. While
   * LangWatch pays it must be chargeable and ends that, for traces and checks alike.
   */
  async acceptPrice({
    organizationId,
    userId,
  }: {
    organizationId: string;
    userId: string;
  }): Promise<void> {
    if ((await this.#listedState({ organizationId })) !== "financed") {
      return this.#accept({ organizationId, userId });
    }
    await this.#charge.assertChargeable({ organizationId, by: "admin" });
    await this.#acceptAndEnd({ organizationId, userId });
  }

  async #acceptAndEnd({
    organizationId,
    userId,
  }: {
    organizationId: string;
    userId: string;
  }): Promise<void> {
    await this.#accept({ organizationId, userId });
    await this.deps.repository.recordEnded({ organizationId, userId, endedAt: this.deps.now() });
    this.#states.clear();
  }

  /** The price covers PII checks too, so their terms are read again. */
  async #accept({
    organizationId,
    userId,
  }: {
    organizationId: string;
    userId: string;
  }): Promise<void> {
    await this.deps.acceptance.accept({ organizationId, userId });
    this.deps.checkTerms.forgetStates();
  }

  /** Refuses what `writeRule` would refuse without an acceptance, before anything is saved. */
  async assertWritableUnasked({
    target,
    piiAfter,
  }: {
    target: RuleTarget;
    piiAfter: PiiAfter;
  }): Promise<void> {
    const { organizationId } = target;
    if ((await this.#listedState({ organizationId })) !== "financed") return;
    if (await this.#changesPii({ target, piiAfter })) {
      throw new PiiFinancingAcceptanceRequiredError();
    }
  }

  async #changesPii({
    target,
    piiAfter,
  }: {
    target: RuleTarget;
    piiAfter: PiiAfter;
  }): Promise<boolean> {
    const rules = await this.deps.rules.listOrganizationRules({
      organizationId: target.organizationId,
    });
    const stored = rules.find(
      (rule) =>
        rule.scopeType === target.scope.scopeType &&
        rule.scopeId === target.scope.scopeId &&
        rule.personalOnly === target.personalOnly,
    );
    return changesPiiSettings({ before: stored?.config.pii, after: piiAfter(stored?.config) });
  }
}
