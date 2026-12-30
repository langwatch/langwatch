/**
 * Running one migration for one organization now, rather than waiting for the next pass: what makes
 * an organization runnable at all, and the status its record reports back. The cohort stays the
 * source of truth on cloud, and the organization's own claim still refuses a concurrent pass.
 */

import {
  MigrationNotAvailableOnInstallationError,
  MigrationPassAlreadyRunningError,
  MigrationRunRequiresEnrollmentError,
  MigrationWaitsForOlderReleaseError,
} from "@langwatch/ops-contract";
import { SystemMigrationRecordNotFoundError } from "@langwatch/system-migrations";
import type { TenantMigrationStatus } from "@langwatch/system-migrations";

import {
  deriveStatusOfMemberSummary,
  type SystemMigrationsServiceDependencies,
} from "../../../rules/system-migration-support.rules.ts";
import { SystemMigrationLookupService } from "./system-migration-lookup.service.ts";

export class SystemMigrationRunService {
  static create(deps: SystemMigrationsServiceDependencies): SystemMigrationRunService {
    return new SystemMigrationRunService(deps);
  }

  private readonly lookup = SystemMigrationLookupService.create();

  private constructor(private readonly deps: SystemMigrationsServiceDependencies) {}

  async runForOrganization({
    organizationId,
    migrationName,
    actorUserId,
  }: {
    organizationId: string;
    migrationName: string;
    actorUserId: string;
  }): Promise<{ status: TenantMigrationStatus | null; waiting: boolean }> {
    const migration = this.lookup.registeredMigration(this.deps, migrationName);
    await this.requireRunnableForOrganization({
      migration,
      organizationId,
      migrationName,
    });
    const oldWriters = await this.deps.oldWritersState?.({ migrationName });
    if (oldWriters?.status === "running") {
      throw new MigrationWaitsForOlderReleaseError({ migrationName, until: oldWriters.until });
    }
    await this.deps.audit({
      userId: actorUserId,
      organizationId,
      action: "systemMigrations.runForOrganization",
      args: { migrationName },
    });
    const summary = await this.deps.runTargetedPass({
      organizationId,
      migrationName,
    });
    // Every tenant was claimed elsewhere, so this run did nothing. For
    // organization-rooted: one tenant, `claimed > 0` same as this condition.
    // For user-rooted: one contended member is partial progress; aborting
    // would discard outcomes of members that finalized.
    if (summary.claimed > 0 && summary.claimed === summary.tenantsSeen) {
      throw new MigrationPassAlreadyRunningError();
    }

    if ((migration.tenant ?? "organization") === "user") {
      // The tenants were the organization's members, so there is no single
      // record to read back: the pass summary is the answer. Any held,
      // parked or still-contended member keeps the organization on the
      // operator's list.
      return { status: deriveStatusOfMemberSummary(summary), waiting: false };
    }

    return this.organizationRecordStatus({ migrationName, organizationId });
  }

  private async requireRunnableForOrganization({
    migration,
    organizationId,
    migrationName,
  }: {
    migration: {
      runsAutomaticallyOnSelfHosted: boolean;
      enrolledAutomatically: boolean;
    };
    organizationId: string;
    migrationName: string;
  }): Promise<void> {
    if (!this.deps.isSaaS() && !migration.runsAutomaticallyOnSelfHosted) {
      throw new MigrationNotAvailableOnInstallationError();
    }

    await this.deps.enrollments.getOrganizationById({ organizationId });

    if (!this.deps.isSaaS()) {
      return;
    }

    // Nothing to be outside of: the migration admits every organization, so
    // a targeted run only brings this one's turn forward.
    if (migration.enrolledAutomatically) {
      return;
    }

    const enrolled = await this.deps.enrollments.isEnrolled({
      organizationId,
      migrationName,
    });
    if (!enrolled) {
      throw new MigrationRunRequiresEnrollmentError({ migrationName });
    }
  }

  private async organizationRecordStatus({
    migrationName,
    organizationId,
  }: {
    migrationName: string;
    organizationId: string;
  }): Promise<{ status: TenantMigrationStatus | null; waiting: boolean }> {
    const [record] = await this.deps.state
      .getRecord({ migrationName, tenantId: organizationId })
      .then((found) => [found], noneWhenNotFound);

    // `migrated` covers two outcomes an operator must not confuse: the
    // migration ran and is held for review, or it did nothing because it is
    // still waiting. Only the migration's own report tells them apart, so
    // the status alone would report a waiting cutover as a held one.
    return {
      status: record?.status ?? null,
      waiting:
        record != null && (this.deps.waitingReports?.[migrationName]?.(record.report) ?? false),
    };
  }
}

function noneWhenNotFound(error: unknown): [] {
  if (error instanceof SystemMigrationRecordNotFoundError) return [];
  throw error;
}
