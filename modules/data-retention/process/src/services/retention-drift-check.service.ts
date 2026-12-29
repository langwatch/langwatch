/**
 * Flags projects whose stored rows carry a period other than the one they resolve to now: deferred
 * (warned) under a shorter save left unapplied or a held rewrite, else unexpected (an error).
 * Spec: modules/data-retention/specs/retention-drift-check.feature
 */
import { type RetentionCategory, retentionCategories } from "@langwatch/data-retention-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { type CounterHandle, counter } from "@langwatch/observability/metrics";

import type { DataRetentionDirectoryReader } from "../app/data-retention.app.ts";
import type { RetentionDrift } from "../eventing/retention-drift.events.ts";
import type { RetentionApplyStatusRepository } from "../repositories/retention-apply-status.repository.ts";
import {
  driftedRowsByTable,
  driftedStamps,
  retentionDriftKind,
} from "../rules/retention-drift.rules.ts";
import {
  hasDeferredShortening,
  type ScopeApplyRecord,
} from "../rules/stored-apply-status.rules.ts";
import { groupedBy } from "../rules/stored-retention-count.rules.ts";
import type { DataRetentionService } from "./data-retention.service.ts";
import type { StoredRetentionCountService } from "./stored-retention-count.service.ts";
import type { StoredRetentionHoldService } from "./stored-retention-hold.service.ts";

/** Rows newer than a day are left out: a save made during the check is not drift. */
const SETTLED_AFTER_MS = 86_400_000;

export const RETENTION_DRIFT_METRIC_NAME = "langwatch_data_retention_drift_projects_total";

type Options = Readonly<{
  /** Archived projects included: their stored rows are still kept on their stamps. */
  projects: Pick<DataRetentionService, "findScopeProjectIds" | "getResolvedForProjects">;
  stored: Pick<StoredRetentionCountService, "readStamps">;
  applyStatus: Pick<RetentionApplyStatusRepository, "findForOrganization">;
  directory: Pick<DataRetentionDirectoryReader, "findOrganizationDirectory">;
  hold: Pick<StoredRetentionHoldService, "isHeld">;
  logger?: Logger;
  drifts?: CounterHandle;
}>;

/** Whether a project's category sits under a shorter save still waiting for its apply. */
type DeferredLookup = (input: { projectId: string; category: RetentionCategory }) => boolean;

export class RetentionDriftCheckService {
  private readonly logger: Logger;
  private readonly drifts: CounterHandle;

  static create(options: Options): RetentionDriftCheckService {
    return new RetentionDriftCheckService(options);
  }

  private constructor(private readonly options: Options) {
    this.logger = options.logger ?? createLogger("langwatch:data-retention:retention-drift");
    this.drifts =
      options.drifts ??
      counter({
        name: RETENTION_DRIFT_METRIC_NAME,
        description:
          "Projects whose stored rows carry a retention other than their current setting",
      });
  }

  /** Every stored row of the organization's projects; a table that cannot be read is skipped. */
  async check({
    organizationId,
    at,
  }: {
    organizationId: string;
    at: number;
  }): Promise<RetentionDrift[]> {
    const { projects, stored } = this.options;
    const projectIds = await projects.findScopeProjectIds({
      organizationId,
      scope: { scopeType: "ORGANIZATION", scopeId: organizationId },
    });
    const resolved = await projects.getResolvedForProjects({ projectIds });
    const deferred = await this.deferredLookup({ organizationId });
    const { stamps, unread } = await stored.readStamps({
      projectIds: [...resolved.keys()],
      nowMs: at,
      storedBeforeMs: at - SETTLED_AFTER_MS,
      listedOnly: true,
    });
    for (const { table, projectIds: skipped } of unread) {
      this.logger.warn(
        { organizationId, table, projectId: skipped[0], projects: skipped.length },
        "Retention drift check could not read stored rows",
      );
    }
    const stampsOf = groupedBy(stamps, (each) => `${each.projectId}/${each.retentionClass}`);
    const drifted: RetentionDrift[] = [];
    for (const [projectId, retention] of resolved) {
      for (const category of retentionCategories) {
        const own = stampsOf.get(`${projectId}/${category}`) ?? [];
        const expectedDays = retention[category];
        const found = driftedStamps({ expectedDays, stamps: own });
        if (found.length === 0) continue;
        const kind = retentionDriftKind({
          expectedDays,
          found,
          deferredShortening: deferred({ projectId, category }),
          rewritesHeld: await this.isHeld({ organizationId, projectId }),
        });
        const drift = { projectId, category, expectedDays, found, kind };
        drifted.push(drift);
        this.report({
          organizationId,
          drift,
          tables: driftedRowsByTable({ expectedDays, stamps: own }),
        });
      }
    }
    return drifted;
  }

  /** A hold that cannot be asked excuses nothing, so the drift stays an error. */
  private async isHeld({
    organizationId,
    projectId,
  }: {
    organizationId: string;
    projectId: string;
  }): Promise<boolean> {
    try {
      return await this.options.hold.isHeld({ projectId });
    } catch (error) {
      this.logger.warn(
        { organizationId, projectId, error },
        "Retention drift check could not ask whether rewrites are held",
      );
      return false;
    }
  }

  /** An apply status that cannot be read marks nothing deferred, so every drift stays an error. */
  private async deferredLookup({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<DeferredLookup> {
    let records: ScopeApplyRecord[];
    let teamOfProject: Map<string, string>;
    try {
      const [found, directory] = await Promise.all([
        this.options.applyStatus.findForOrganization({ organizationId }),
        this.options.directory.findOrganizationDirectory({ organizationId }),
      ]);
      records = found;
      teamOfProject = new Map(directory.projects.map((project) => [project.id, project.teamId]));
    } catch (error) {
      this.logger.warn(
        { organizationId, error },
        "Retention drift check could not read the apply status; every drift reads as unexpected",
      );
      return () => false;
    }
    return ({ projectId, category }) =>
      hasDeferredShortening({ organizationId, projectId, category, records, teamOfProject });
  }

  private report({
    organizationId,
    drift,
    tables,
  }: {
    organizationId: string;
    drift: RetentionDrift;
    tables: Readonly<Record<string, number>>;
  }) {
    this.drifts.inc({ category: drift.category, kind: drift.kind }, 1);
    const fields = {
      organizationId,
      projectId: drift.projectId,
      category: drift.category,
      kind: drift.kind,
      expected_days: drift.expectedDays,
      found: drift.found,
      tables,
    };
    if (drift.kind === "deferred") {
      this.logger.warn(
        fields,
        "Stored rows keep another retention: a shorter save was not applied, or rewrites are held",
      );
      return;
    }
    this.logger.error(
      fields,
      "Stored rows carry a retention other than the project's current setting",
    );
  }
}
