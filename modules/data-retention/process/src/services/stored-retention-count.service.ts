/**
 * Counts the stamps stored rows carry, per project and table, beside the project's setting and the
 * days the usage meter counted.
 * Spec: modules/data-retention/specs/stored-retention-count.feature
 */
import type {
  ResolvedRetention,
  StoredRetentionReport,
  StoredRetentionUnread,
} from "@langwatch/data-retention-contract";
import type { BillableDayCount, EntitlementApi } from "@langwatch/entitlement-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type {
  DataRetentionProjectPlacement,
  DataRetentionProjectScopeRepository,
} from "../repositories/data-retention-project-scope.repository.ts";
import { groupedBy, retentionClassOfTable } from "../rules/stored-retention-count.rules.ts";
import { firstMeteredDay, METERED_TABLES } from "../rules/stored-retention-gone.rules.ts";
import { countOf, type Measured, type StampGroup } from "../rules/stored-retention-report.rules.ts";
import type { DataRetentionService } from "./data-retention.service.ts";
import { StoredRetentionDeadlineService } from "./stored-retention-deadline.service.ts";
import type { StampsRead, StoredRetentionReadService } from "./stored-retention-read.service.ts";

/** How a refused meter is named beside the tables that could not be read. */
const METER = "usage_meter";

type Options = Readonly<{
  reads: Pick<StoredRetentionReadService, "readStamps">;
  projects: Pick<DataRetentionService, "getResolvedForProjects">;
  placements: Pick<DataRetentionProjectScopeRepository, "findProjectPlacements">;
  /** What each project was metered for per day; none on an install without the meter. */
  meter: Pick<EntitlementApi, "countBillableDays">;
  now?: () => number;
  logger?: Pick<Logger, "warn">;
}>;

export class StoredRetentionCountService {
  readonly #now: () => number;
  readonly #logger: Pick<Logger, "warn">;

  static create(options: Options): StoredRetentionCountService {
    return new StoredRetentionCountService(options);
  }

  private constructor(private readonly options: Options) {
    this.#now = options.now ?? (() => nowInstant().epochMilliseconds);
    this.#logger = options.logger ?? createLogger("langwatch:data-retention:stored-count");
  }

  /** What is not read by `deadlineAtMs` is named unread. */
  async count({
    projectIds,
    deadlineAtMs,
  }: {
    projectIds: readonly string[];
    deadlineAtMs: number;
  }): Promise<StoredRetentionReport> {
    const nowMs = this.#now();
    const deadline = StoredRetentionDeadlineService.create({ ms: deadlineAtMs - nowMs });
    const known = await this.#readProjects({ projectIds, deadline });
    if (known === undefined) return { counts: [], unread: [{ table: null, projectIds }] };
    const { resolved, placements } = known;
    // With no project row there is no setting to compare with, so its rows are named unread.
    const unplaced = projectIds.filter((projectId) => !resolved.has(projectId));
    const [{ stamps, tables, unread }, meter] = await Promise.all([
      this.options.reads.readStamps({
        projectIds: [...resolved.keys()],
        nowMs,
        deadline,
        withDays: true,
      }),
      this.#readMeter({ placements, nowMs, deadline }),
    ]);
    const measured: Measured = {
      resolved,
      createdAt: new Map(placements.map((each) => [each.projectId, each.createdAtMs])),
      metered: meter.metered,
      nowMs,
    };

    // A table read in part would count too few rows, so only its unread entry is answered.
    const partial = new Set(
      unread.flatMap((each) => each.projectIds.map((projectId) => `${projectId}/${each.table}`)),
    );
    const whole = stamps.filter(({ projectId, table }) => !partial.has(`${projectId}/${table}`));
    const counts = this.#groupsOf({ stamps: whole, tables })
      .map((group) => countOf({ group, measured }))
      .filter(({ stamps: held, gone }) => held.length > 0 || (gone?.goneDays ?? 0) > 0);
    return {
      counts,
      unread: [
        ...unread,
        ...meter.unread,
        ...(unplaced.length === 0 ? [] : [{ table: null, projectIds: unplaced }]),
      ],
    };
  }

  /** The projects' settings and places; undefined when they cannot be read in time. */
  async #readProjects({
    projectIds,
    deadline,
  }: {
    projectIds: readonly string[];
    deadline: StoredRetentionDeadlineService;
  }): Promise<
    | { resolved: Map<string, ResolvedRetention>; placements: DataRetentionProjectPlacement[] }
    | undefined
  > {
    try {
      const [resolved, placements] = await deadline.settle(() =>
        Promise.all([
          this.options.projects.getResolvedForProjects({ projectIds }),
          this.options.placements.findProjectPlacements({ projectIds }),
        ]),
      );
      return { resolved, placements };
    } catch (error) {
      this.#logger.warn(
        { projects: projectIds.length, projectId: projectIds[0], error },
        "The projects' retention settings could not be read",
      );
      return undefined;
    }
  }

  /** The stamps by project, table and setting; an empty group where a metered table has none. */
  #groupsOf({ stamps, tables }: Pick<StampsRead, "stamps" | "tables">): StampGroup[] {
    const held = [
      ...groupedBy(stamps, (each) =>
        [each.projectId, each.table, each.retentionClass].join("/"),
      ).values(),
    ].flatMap((group): StampGroup[] => (group[0] ? [{ ...group[0], stamps: group }] : []));
    const seen = new Set(held.map(({ projectId, table }) => `${projectId}/${table}`));
    const empty = tables
      .filter(({ table }) => METERED_TABLES.includes(table))
      .flatMap(({ projectIds, table, hasDeleteRule }) =>
        projectIds
          .filter((projectId) => !seen.has(`${projectId}/${table}`))
          .map((projectId) => ({
            projectId,
            table,
            hasDeleteRule,
            ...retentionClassOfTable(table),
            stamps: [],
          })),
      );
    return [...held, ...empty];
  }

  /** Each organization's meter, one at a time: it lies on the organization's own server. */
  async #readMeter({
    placements,
    nowMs,
    deadline,
  }: {
    placements: readonly DataRetentionProjectPlacement[];
    nowMs: number;
    deadline: StoredRetentionDeadlineService;
  }): Promise<{ metered: Map<string, BillableDayCount[]>; unread: StoredRetentionUnread[] }> {
    const metered = new Map<string, BillableDayCount[]>();
    const unread: StoredRetentionUnread[] = [];
    const fromDay = firstMeteredDay({ nowMs });
    for (const [organizationId, placed] of groupedBy(placements, (each) => each.organizationId)) {
      const projectIds = placed.map((each) => each.projectId);
      try {
        const days = await deadline.settle(() =>
          this.options.meter.countBillableDays({ organizationId, projectIds, fromDay }),
        );
        const byProject = groupedBy(days, (each) => each.projectId);
        for (const projectId of projectIds) metered.set(projectId, byProject.get(projectId) ?? []);
      } catch (error) {
        unread.push({ table: METER, projectIds });
        this.#logger.warn(
          { table: METER, projects: projectIds.length, projectId: projectIds[0], error },
          "Stored retention could not be read",
        );
      }
    }
    return { metered, unread };
  }
}
