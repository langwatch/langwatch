// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import type {
  BillingUsageLimitOrganization,
  ResourceLimitNotifierInput,
} from "@langwatch/enterprise-billing-contract";
import { LIMIT_TYPE_DISPLAY_LABELS } from "@langwatch/enterprise-licensing-contract";
import { createLogger } from "@langwatch/observability";

import type { BillingCooldownCache } from "./billing-alert-cooldown.service.ts";
import type { BillingErrorReporter } from "./billing-error-reporter.service.ts";
import type { NotificationService } from "./billing-usage-notice.service.ts";
import type { SaaSPlanProviderService } from "./plan-provider.service.ts";

const logger = createLogger("langwatch:billing:resourceLimitAlert");

type ResourceLimitAlertDependencies = Readonly<{
  isSaas: boolean;
  /** Main's per-process 24h damper, keyed by organization and limit. */
  cooldown: BillingCooldownCache;
  organizations: Pick<BillingUsageLimitOrganization, "findWithAdmins">;
  plans: Pick<SaaSPlanProviderService, "getActivePlan">;
  notices: Pick<
    NotificationService,
    "sendSlackResourceLimitAlert" | "sendSlackSeatRequest" | "sendSlackPiiNotChargeable"
  >;
  errors: BillingErrorReporter;
}>;

/** Main's `usageLimits.notifyResourceLimitReached`: the ops Slack alert for a reached seat limit. */
export class ResourceLimitAlertService {
  static create(dependencies: ResourceLimitAlertDependencies): ResourceLimitAlertService {
    return new ResourceLimitAlertService(dependencies);
  }

  /** Organizations whose not chargeable notice is being sent, so two refusals send one. */
  readonly #noticing = new Set<string>();

  private constructor(private readonly dependencies: ResourceLimitAlertDependencies) {}

  async notifyResourceLimitReached({
    organizationId,
    limitType,
    current,
    max,
  }: ResourceLimitNotifierInput): Promise<void> {
    const { isSaas, cooldown, organizations, plans, notices, errors } = this.dependencies;
    if (!isSaas) return;

    const cooldownKey = `${organizationId}:${limitType}`;
    if (await cooldown.find(cooldownKey)) return;
    await cooldown.set(cooldownKey, true);

    try {
      const organization = await organizations.findWithAdmins(organizationId);
      if (!organization) {
        await cooldown.delete(cooldownKey);
        return;
      }

      const admin = organization.members[0]?.user;
      const plan = await plans.getActivePlan(organizationId).catch(() => null);
      await notices.sendSlackResourceLimitAlert({
        organizationId,
        organizationName: organization.name,
        adminName: admin?.name ?? undefined,
        adminEmail: admin?.email ?? undefined,
        planName: plan?.name ?? "unknown",
        limitType: LIMIT_TYPE_DISPLAY_LABELS[limitType],
        current,
        max,
      });
    } catch (error) {
      // Reported, then released, so the next attempt is let through: as main.
      logger.error(
        { error, organizationId, limitType },
        "[billing] Failed to send resource limit alert",
      );
      errors.capture(error instanceof Error ? error : new Error(String(error)), {
        organizationId,
        limitType,
      });
      await cooldown.delete(cooldownKey);
    }
  }

  /** Operators hear an admin accepted the PII price with no bill to charge; never throws. */
  async notifyPiiNotChargeable(input: { organizationId: string }): Promise<void> {
    if (!this.dependencies.isSaas || this.#noticing.has(input.organizationId)) return;
    this.#noticing.add(input.organizationId);
    try {
      await this.#sendPiiNotChargeable(input);
    } finally {
      this.#noticing.delete(input.organizationId);
    }
  }

  async #sendPiiNotChargeable({ organizationId }: { organizationId: string }): Promise<void> {
    const { cooldown, plans, notices, errors } = this.dependencies;
    const cooldownKey = `${organizationId}:pii_not_chargeable`;
    if (await cooldown.find(cooldownKey)) return;
    await cooldown.set(cooldownKey, true);
    try {
      const plan = await plans.getActivePlan(organizationId).catch(() => null);
      const sent = await notices.sendSlackPiiNotChargeable({
        organizationId,
        planName: plan?.name ?? "unknown",
      });
      if (!sent) await cooldown.delete(cooldownKey);
    } catch (error) {
      logger.error({ error, organizationId }, "[billing] PII not chargeable notice failed");
      errors.capture(error instanceof Error ? error : new Error(String(error)), {
        organizationId,
      });
      await cooldown.delete(cooldownKey);
    }
  }

  /** Sales hear of a seat request on an account-managed plan; SaaS only, never throws. */
  async notifySalesOfSeatRequest(input: {
    organizationId: string;
    organizationName: string;
    plan: string;
    seats: number;
    requestedSeats: number;
  }): Promise<{ sent: boolean }> {
    if (!this.dependencies.isSaas) return { sent: false };
    try {
      return { sent: await this.dependencies.notices.sendSlackSeatRequest(input) };
    } catch (error) {
      logger.error(
        { error, organizationId: input.organizationId },
        "[billing] Seat request notice failed",
      );
      this.dependencies.errors.capture(error instanceof Error ? error : new Error(String(error)), {
        organizationId: input.organizationId,
      });
      return { sent: false };
    }
  }
}
