/**
 * Counts the stamps stored rows carry, per project and table, on whichever ClickHouse server holds
 * them, and sets them beside the project's setting.
 * Spec: modules/data-retention/specs/stored-retention-count.feature
 */
import type {
  ResolvedRetention,
  StoredRetentionClass,
  StoredRetentionCount,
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
import type {
  ClickHouseTarget,
  RetroactiveRetentionRepository,
} from "../repositories/retroactive-retention.repository.ts";
import type {
  StoredRetentionRepository,
  StoredRetentionStampRow,
  StoredRetentionTable,
} from "../repositories/stored-retention.repository.ts";
import { keepsLonger } from "../rules/retention-period.rules.ts";
import {
  firstPossibleDays,
  groupedBy,
  isIdIndex,
  maxMissingDaysOf,
  retentionClassOfTable,
  settingDaysOf,
} from "../rules/stored-retention-count.rules.ts";
import {
  firstMeteredDay,
  goneDaysOf,
  METERED_TABLES,
  meteredKindOf,
} from "../rules/stored-retention-gone.rules.ts";
import type { DataRetentionService } from "./data-retention.service.ts";

/** Bounds the ids one statement names. */
const PROJECTS_PER_READ = 100;
/** How a refused meter is named beside the tables that could not be read. */
const METER = "usage_meter";
/** Tables read at once on one server. */
const TABLES_AT_ONCE = 3;

type Options = Readonly<{
  stored: StoredRetentionRepository;
  targets: Pick<RetroactiveRetentionRepository, "getProjectTarget">;
  projects: Pick<DataRetentionService, "getResolvedForProjects">;
  placements: Pick<DataRetentionProjectScopeRepository, "findProjectPlacements">;
  /** What each project was metered for per day; none on an install without the meter. */
  meter: Pick<EntitlementApi, "countBillableDays">;
  now?: () => number;
  logger?: Pick<Logger, "warn">;
}>;

/** One stamp of one project in one table, with the setting it follows named. */
export type StoredRetentionStamps = Omit<StoredRetentionStampRow, "retentionClass"> &
  Readonly<{
    table: string;
    retentionClass: StoredRetentionClass;
    isListed: boolean;
    hasDeleteRule: boolean;
  }>;

/** One table read for these projects, whether or not it holds a row of theirs. */
type TableRead = Readonly<{ table: string; hasDeleteRule: boolean; projectIds: string[] }>;
type StampsRead = {
  stamps: StoredRetentionStamps[];
  tables: TableRead[];
  unread: StoredRetentionUnread[];
};
/** One project's stamps in one table that follow one setting. */
type StampGroup = Pick<
  StoredRetentionStamps,
  "projectId" | "table" | "retentionClass" | "isListed" | "hasDeleteRule"
> &
  Readonly<{ stamps: readonly StoredRetentionStamps[] }>;
type Measured = Readonly<{
  resolved: ReadonlyMap<string, ResolvedRetention>;
  createdAt: ReadonlyMap<string, number | undefined>;
  /** By project; one the meter could not be read for is absent. */
  metered: ReadonlyMap<string, readonly BillableDayCount[]>;
  nowMs: number;
}>;
type ReadInput = Readonly<{
  projectIds: readonly string[];
  nowMs: number;
  /** Counts only rows older than this instant. */
  storedBeforeMs?: number;
  /** Leaves out the tables no retention list names, and the id indexes. */
  listedOnly?: boolean;
  /** Names every stored day of the tables the usage meter follows. */
  withDays?: boolean;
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

  async count({ projectIds }: { projectIds: readonly string[] }): Promise<StoredRetentionReport> {
    const nowMs = this.#now();
    const [resolved, placements] = await Promise.all([
      this.options.projects.getResolvedForProjects({ projectIds }),
      this.options.placements.findProjectPlacements({ projectIds }),
    ]);
    // With no project row there is no setting to compare with, so its rows are named unread.
    const unplaced = projectIds.filter((projectId) => !resolved.has(projectId));
    const [{ stamps, tables, unread }, meter] = await Promise.all([
      this.readStamps({ projectIds: [...resolved.keys()], nowMs, withDays: true }),
      this.#readMeter({ placements, nowMs }),
    ]);
    const measured: Measured = {
      resolved,
      createdAt: new Map(placements.map((each) => [each.projectId, each.createdAtMs])),
      metered: meter.metered,
      nowMs,
    };

    const counts = this.#groupsOf({ stamps, tables })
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
  }: {
    placements: readonly DataRetentionProjectPlacement[];
    nowMs: number;
  }): Promise<{ metered: Map<string, BillableDayCount[]>; unread: StoredRetentionUnread[] }> {
    const metered = new Map<string, BillableDayCount[]>();
    const unread: StoredRetentionUnread[] = [];
    const fromDay = firstMeteredDay({ nowMs });
    for (const [organizationId, placed] of groupedBy(placements, (each) => each.organizationId)) {
      const projectIds = placed.map((each) => each.projectId);
      try {
        const days = await this.options.meter.countBillableDays({
          organizationId,
          projectIds,
          fromDay,
        });
        const byProject = groupedBy(days, (each) => each.projectId);
        for (const projectId of projectIds) metered.set(projectId, byProject.get(projectId) ?? []);
      } catch (error) {
        this.#refused({ read: { unread }, table: METER, projectIds, error });
      }
    }
    return { metered, unread };
  }

  /** The projects' stamps on every server that holds them; what cannot be read is named. */
  async readStamps({ projectIds, ...input }: ReadInput): Promise<StampsRead> {
    const read: StampsRead = { stamps: [], tables: [], unread: [] };
    const servers = new Map<string, { target: ClickHouseTarget; projectIds: string[] }>();
    for (const projectId of projectIds) {
      try {
        const target = await this.options.targets.getProjectTarget({ projectId });
        const key = target.organizationId ?? "";
        const server = servers.get(key) ?? { target, projectIds: [] };
        server.projectIds.push(projectId);
        servers.set(key, server);
      } catch (error) {
        this.#refused({ read, table: null, projectIds: [projectId], error });
      }
    }
    for (const server of servers.values()) await this.#readServer({ ...input, ...server, read });
    return read;
  }

  async #readServer({
    target,
    projectIds,
    read,
    listedOnly,
    ...input
  }: ReadInput & { target: ClickHouseTarget; read: StampsRead }): Promise<void> {
    let tables: StoredRetentionTable[];
    try {
      tables = await this.options.stored.findTables({ target });
    } catch (error) {
      this.#refused({ read, table: null, projectIds, error });
      return;
    }
    const wanted = tables.filter(
      ({ table }) => !listedOnly || (!isIdIndex(table) && retentionClassOfTable(table).isListed),
    );
    for (let start = 0; start < wanted.length; start += TABLES_AT_ONCE) {
      await Promise.all(
        wanted
          .slice(start, start + TABLES_AT_ONCE)
          .map((table) => this.#readTable({ ...input, target, projectIds, read, table })),
      );
    }
  }

  async #readTable({
    target,
    projectIds,
    read,
    table,
    nowMs,
    storedBeforeMs,
    withDays,
  }: ReadInput & {
    target: ClickHouseTarget;
    read: StampsRead;
    table: StoredRetentionTable;
  }): Promise<void> {
    const { retentionClass, isListed } = retentionClassOfTable(table.table);
    for (let start = 0; start < projectIds.length; start += PROJECTS_PER_READ) {
      const chunk = projectIds.slice(start, start + PROJECTS_PER_READ);
      try {
        const rows = await this.options.stored.countStamps({
          target,
          table,
          projectIds: chunk,
          nowMs,
          ...(storedBeforeMs === undefined ? {} : { storedBeforeMs }),
          withDays: withDays === true && METERED_TABLES.includes(table.table),
        });
        read.tables.push({
          table: table.table,
          hasDeleteRule: table.hasDeleteRule,
          projectIds: chunk,
        });
        read.stamps.push(
          ...rows.map((row) => ({
            ...row,
            table: table.table,
            retentionClass: row.retentionClass ?? retentionClass,
            isListed,
            hasDeleteRule: table.hasDeleteRule,
          })),
        );
      } catch (error) {
        this.#refused({ read, table: table.table, projectIds: chunk, error });
      }
    }
  }

  #refused({
    read,
    table,
    projectIds,
    error,
  }: StoredRetentionUnread & { read: Pick<StampsRead, "unread">; error: unknown }): void {
    read.unread.push({ table, projectIds: [...projectIds] });
    this.#logger.warn(
      { table, projects: projectIds.length, projectId: projectIds[0], error },
      "Stored retention could not be read",
    );
  }
}

/** One group beside its project's setting. */
function countOf({
  group: { stamps, projectId, table, retentionClass, isListed, hasDeleteRule },
  measured: { resolved, createdAt, metered, nowMs },
}: {
  group: StampGroup;
  measured: Measured;
}): StoredRetentionCount {
  const retention = resolved.get(projectId);
  if (!retention) throw new Error("Stored stamps were read for a project with no setting");
  const settingDays = settingDaysOf({ retentionClass, resolved: retention });
  const oldestDay =
    stamps
      .flatMap((each) => (each.oldestDay === null ? [] : [each.oldestDay]))
      .toSorted()
      .at(0) ?? null;
  const firstDays = firstPossibleDays({
    settingDays,
    createdAtMs: createdAt.get(projectId),
    nowMs,
  });
  const kind = meteredKindOf(table);
  const days = metered.get(projectId)?.filter((each) => each.category === kind);
  return {
    projectId,
    table,
    retentionClass,
    settingDays,
    oldestDay,
    maxMissingDays:
      oldestDay === null || firstDays.length === 0
        ? null
        : maxMissingDaysOf({ oldestDay, firstDays }),
    gone:
      kind === "not_metered" || !days
        ? null
        : goneDaysOf({
            metered: days,
            storedDays: new Set(stamps.flatMap((each) => each.storedDays ?? [])),
            settingDays,
            nowMs,
          }),
    hasDeleteRule,
    isListed,
    stamps: stamps
      .map(({ retentionDays, rows, pastDateRows }) => ({
        retentionDays,
        rows,
        pastDateRows,
        keepsShorter: keepsLonger({ days: settingDays, thanDays: retentionDays }),
        keepsLonger: keepsLonger({ days: retentionDays, thanDays: settingDays }),
      }))
      .toSorted((left, right) => left.retentionDays - right.retentionDays),
  };
}
