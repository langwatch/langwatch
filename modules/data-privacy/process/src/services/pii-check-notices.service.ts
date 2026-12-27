/**
 * Tells an organization's admins (through a fact nurturing reads) and operators that its PII
 * checks near their monthly maximum, or paused at it, once each a month.
 * Spec: modules/data-privacy/specs/pii-checks-monthly-maximum.feature
 */
import type { PiiChecksMaximumNoticedEventData } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type {
  PiiChecksNoticeClaim,
  PiiModelFinancingRepository,
} from "../repositories/pii-model-financing.repository.ts";
import {
  alertDayOf,
  monthNameOf,
  nextUtcMonthStartOf,
  utcMinuteOf,
} from "../rules/pii-model-financing.rules.ts";

const logger = createLogger("langwatch:data-privacy:pii-check-notices");

type CheckNotice = Readonly<{
  organizationId: string;
  alert: "warning" | "maximum";
  /** The UTC month whose checks reached it. */
  monthStart: number;
  usedNanoUsd: number;
  maximumNanoUsd: number;
  charged: boolean;
  guardrails: boolean;
}>;

type CheckNoticesDependencies = {
  repository: Pick<PiiModelFinancingRepository, "claimChecksNotice" | "releaseChecksNotice">;
  billing: Pick<BillingApi, "noticePiiChecksMaximum">;
  /** Records the fact nurturing tells the admins from. */
  recordNoticed: (fact: PiiChecksMaximumNoticedEventData) => Promise<void>;
  now: () => number;
};

export class PiiCheckNoticesService {
  static create(
    input: Omit<CheckNoticesDependencies, "now"> & { now?: () => number },
  ): PiiCheckNoticesService {
    return new PiiCheckNoticesService({
      ...input,
      now: input.now ?? (() => nowInstant().epochMilliseconds),
    });
  }

  /** The unsent notices that could not be given back yet, one per organization. */
  readonly #unreleased = new Map<string, PiiChecksNoticeClaim>();

  private constructor(private readonly deps: CheckNoticesDependencies) {}

  /** Never throws. A notice that did not reach operators is given back and tried again. */
  async tell({ monthStart, ...notice }: CheckNotice): Promise<void> {
    const { organizationId, alert, maximumNanoUsd, charged } = notice;
    const noticeDay = alertDayOf({ monthStart, alert: alert === "maximum" ? "cap" : "warning" });
    const claim = { organizationId, noticeDay, maximumNanoUsd, charged };
    try {
      await this.#releaseUnsent({ organizationId });
      if (!(await this.deps.repository.claimChecksNotice(claim))) return;
      if (await this.#send({ notice, monthStart })) return;
      this.#unreleased.set(organizationId, claim);
      await this.#releaseUnsent({ organizationId });
    } catch (error) {
      logger.error({ organizationId, error }, "could not record the PII checks maximum notice");
    }
  }

  /** The fact is recorded once whatever repeats it, so a retry reaches operators alone. */
  async #send({
    notice,
    monthStart,
  }: {
    notice: Omit<CheckNotice, "monthStart">;
    monthStart: number;
  }): Promise<boolean> {
    const now = this.deps.now();
    const month = monthNameOf(monthStart);
    const { organizationId, alert, usedNanoUsd, maximumNanoUsd, guardrails } = notice;
    try {
      await this.deps.recordNoticed({
        ...notice,
        tenantId: organizationId,
        occurredAt: now,
        month,
        resumesAt: nextUtcMonthStartOf(monthStart),
      });
      return await this.deps.billing.noticePiiChecksMaximum({
        organizationId,
        alert,
        at: utcMinuteOf(now),
        month,
        usedNanoUsd,
        maximumNanoUsd,
        guardrails,
      });
    } catch (error) {
      logger.error({ organizationId, error }, "the PII checks maximum notice was not sent");
      return false;
    }
  }

  async #releaseUnsent({ organizationId }: { organizationId: string }): Promise<void> {
    const claim = this.#unreleased.get(organizationId);
    if (!claim) return;
    await this.deps.repository.releaseChecksNotice(claim);
    this.#unreleased.delete(organizationId);
  }
}
