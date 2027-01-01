import {
  GROWTH_INCLUDED_RETENTION_DAYS,
  PLATFORM_DEFAULT_RETENTION_DAYS,
  retentionCategories,
  type RetentionCategory,
  type RetentionPolicy,
} from "@langwatch/data-retention-contract";
import { isGrowthSeatEventPlan } from "@langwatch/enterprise-billing-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import type { TenantMigrationOutcome } from "@langwatch/system-migrations";

import type { DataRetentionRepositories } from "../repositories/data-retention.repositories.ts";
import type { RetentionChangeHistoryService } from "./retention-change-history.service.ts";
import type { StoredRetentionHoldService } from "./stored-retention-hold.service.ts";

/** One write stamps both dates of a setting; further apart than this, it was saved again. */
const SAME_SAVE_MS = 1_000;

type SkipReason =
  | "no_live_growth_subscription"
  | "own_clickhouse_server"
  | "nothing_to_change"
  | "organization_changed_storage"
  | "audit_log_empty"
  | "audit_log_starts_later"
  | "change_not_in_audit_log"
  | "audit_entry_unclear"
  | "changed_meanwhile";

/** `oldDays` is null where the organization had no setting. */
type SavedDays = Readonly<{
  category: RetentionCategory;
  oldDays: number | null;
  newDays: number;
}>;

type Options = Readonly<{
  entitlement: Pick<EntitlementApi, "getActivePlan">;
  history: Pick<RetentionChangeHistoryService, "getHistory">;
  hold: Pick<StoredRetentionHoldService, "isSwitchedOn">;
  repositories: Pick<
    DataRetentionRepositories,
    "policies" | "cache" | "projectScopes" | "retroactive" | "applyStatus"
  >;
  logger?: Pick<Logger, "info">;
}>;

/**
 * Gives one organization on a live Growth subscription the storage time the plan includes, once.
 * Saves settings only: it records no extension, so no stored row is rewritten because of it.
 * Spec: modules/data-retention/specs/growth-included-storage-existing-plans.feature
 */
export class GrowthIncludedRetentionService {
  readonly #logger: Pick<Logger, "info">;

  static create(options: Options): GrowthIncludedRetentionService {
    return new GrowthIncludedRetentionService(options);
  }

  private constructor(private readonly options: Options) {
    this.#logger = options.logger ?? createLogger("langwatch:data-retention:growth-included");
  }

  async migrateTenant({ tenantId }: { tenantId: string }): Promise<TenantMigrationOutcome> {
    const organizationId = tenantId;
    if (!(await this.#hasLiveGrowthSubscription(organizationId))) {
      return this.#skip({ organizationId, reason: "no_live_growth_subscription" });
    }
    const { policies, projectScopes } = this.options.repositories;
    const projectIds = await projectScopes.findProjectIds({ organizationId });
    if (await this.#hasOwnServer({ organizationId, projectId: projectIds[0] })) {
      return this.#skip({ organizationId, reason: "own_clickhouse_server" });
    }
    const settings = (await policies.findAllInOrganization({ organizationId })).filter(
      (row) => row.scopeType === "ORGANIZATION" && row.scopeId === organizationId,
    );
    const targets = raisable(settings);
    if (targets.length === 0) return this.#skip({ organizationId, reason: "nothing_to_change" });

    const reason = await this.#reasonToLeaveAlone({ organizationId, projectIds, settings });
    if (reason) return this.#skip({ organizationId, reason });
    // A switch that is off or cannot be read leaves the organization for the next pass.
    if (!(await this.options.hold.isSwitchedOn())) return this.#wait({ organizationId });

    const saved = await this.#save({ organizationId, projectIds, targets });
    if (saved.length === 0) return this.#skip({ organizationId, reason: "changed_meanwhile" });
    this.#logger.info({ organizationId, saved }, "Growth plan storage time saved");
    return { status: "finalized", report: { kind: "growth_included_retention", saved } };
  }

  async #hasLiveGrowthSubscription(organizationId: string): Promise<boolean> {
    const plan = await this.options.entitlement.getActivePlan({ organizationId });
    return plan.planSource === "subscription" && !plan.free && isGrowthSeatEventPlan(plan.type);
  }

  /** Its projects share one server; an organization without projects is looked up by its route. */
  async #hasOwnServer({
    organizationId,
    projectId,
  }: {
    organizationId: string;
    projectId: string | undefined;
  }): Promise<boolean> {
    const { retroactive } = this.options.repositories;
    if (retroactive.keepForeverTargets().some((each) => each.organizationId === organizationId)) {
      return true;
    }
    if (projectId === undefined) return false;
    return (await retroactive.getProjectTarget({ projectId })).organizationId !== undefined;
  }

  /** A change, a removal, or a question the audit log cannot answer. */
  async #reasonToLeaveAlone({
    organizationId,
    projectIds,
    settings,
  }: {
    organizationId: string;
    projectIds: readonly string[];
    settings: readonly RetentionPolicy[];
  }): Promise<SkipReason | undefined> {
    const { firstEntryAtMs, organizationSetting } = await this.options.history.getHistory({
      organizationId,
      projectIds,
    });
    if (organizationSetting === "changed") return "organization_changed_storage";
    if (organizationSetting === "unclear") return "audit_entry_unclear";
    if (firstEntryAtMs === undefined) return "audit_log_empty";
    if (settings.some(({ createdAt }) => createdAt.getTime() < firstEntryAtMs)) {
      return "audit_log_starts_later";
    }
    if (settings.some(wasSavedAgain)) return "change_not_in_audit_log";
    const records = await this.options.repositories.applyStatus.findForOrganization({
      organizationId,
    });
    const savedByHand = records.some(
      (record) => record.scopeType === "ORGANIZATION" && record.changedAt !== null,
    );
    return savedByHand ? "change_not_in_audit_log" : undefined;
  }

  /** Each write holds only if the setting is still as it was read, so a customer's save wins. */
  async #save({
    organizationId,
    projectIds,
    targets,
  }: {
    organizationId: string;
    projectIds: readonly string[];
    targets: readonly RaisableSetting[];
  }): Promise<SavedDays[]> {
    const { policies, cache } = this.options.repositories;
    const saved: SavedDays[] = [];
    for (const { category, seen } of targets) {
      const rule = {
        organizationId,
        scope: { scopeType: "ORGANIZATION" as const, scopeId: organizationId },
        category,
        retentionDays: GROWTH_INCLUDED_RETENTION_DAYS,
      };
      const wasSaved = seen
        ? await policies.replaceIfUnchanged({ ...rule, seen })
        : (await policies.createIfAbsentForScope(rule)).retentionDays === rule.retentionDays;
      if (!wasSaved) continue;
      saved.push({ category, oldDays: seen?.retentionDays ?? null, newDays: rule.retentionDays });
    }
    await Promise.all(projectIds.map((projectId) => cache.delete(projectId)));
    return saved;
  }

  /** Done for good: an organization that buys Growth later gets the time when its plan starts. */
  #skip({
    organizationId,
    reason,
  }: {
    organizationId: string;
    reason: SkipReason;
  }): TenantMigrationOutcome {
    this.#logger.info({ organizationId, reason }, "Growth plan storage time left as it is");
    return { status: "finalized", report: { kind: "growth_included_retention", skipped: reason } };
  }

  #wait({ organizationId }: { organizationId: string }): TenantMigrationOutcome {
    const waiting = "stored_rewrites_not_held";
    this.#logger.info(
      { organizationId, reason: waiting },
      "Growth plan storage time waits: rewrites of stored data are not held",
    );
    return {
      status: "migrated",
      heldReason: "pending",
      report: { kind: "growth_included_retention", waiting },
    };
  }
}

type RaisableSetting = Readonly<{ category: RetentionCategory; seen?: RetentionPolicy }>;

/** The categories without a setting, and those on the time every plan once started on. */
function raisable(settings: readonly RetentionPolicy[]): RaisableSetting[] {
  return retentionCategories.flatMap((category): RaisableSetting[] => {
    const seen = settings.find((row) => row.category === category);
    if (!seen) return [{ category }];
    return seen.retentionDays === PLATFORM_DEFAULT_RETENTION_DAYS ? [{ category, seen }] : [];
  });
}

function wasSavedAgain({ createdAt, updatedAt }: RetentionPolicy): boolean {
  return updatedAt.getTime() - createdAt.getTime() > SAME_SAVE_MS;
}
