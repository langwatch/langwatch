/**
 * Reads the stamps projects' stored rows carry, table by table, on whichever ClickHouse server
 * holds them. A read that is too large is split, and what stays unread is named.
 * Spec: modules/data-retention/specs/stored-retention-count.feature
 */
import type { StoredRetentionUnread } from "@langwatch/data-retention-contract";
import { createLogger, type Logger } from "@langwatch/observability";

import type {
  ClickHouseTarget,
  RetroactiveRetentionRepository,
} from "../repositories/retroactive-retention.repository.ts";
import {
  StoredRetentionReadOverLimitError,
  type StoredRetentionRepository,
  type StoredRetentionStampRow,
  type StoredRetentionTable,
} from "../repositories/stored-retention.repository.ts";
import {
  groupedBy,
  isIdIndex,
  mergedStampRows,
  retentionClassOfTable,
} from "../rules/stored-retention-count.rules.ts";
import { METERED_TABLES } from "../rules/stored-retention-gone.rules.ts";
import type { StoredRetentionStamps } from "../rules/stored-retention-report.rules.ts";
import type { StoredRetentionDeadlineService } from "./stored-retention-deadline.service.ts";

/** Projects one statement names. */
const PROJECTS_PER_READ = 100;
/** How many it names where the read before stopped at its limit; then one partition at a time. */
const FEWER_PROJECTS = [10, 1];
/** Tables read at once on one server. */
const TABLES_AT_ONCE = 3;

/** One table read whole for these projects, whether or not it holds a row of theirs. */
type TableRead = Readonly<{ table: string; hasDeleteRule: boolean; projectIds: string[] }>;
export type StampsRead = {
  /** A project named unread for a table can have the stamps of a part of its rows here. */
  stamps: StoredRetentionStamps[];
  tables: TableRead[];
  unread: StoredRetentionUnread[];
};
type ReadInput = Readonly<{
  projectIds: readonly string[];
  nowMs: number;
  /** What is not reached by then is named unread. */
  deadline: StoredRetentionDeadlineService;
  /** Counts only rows older than this instant. */
  storedBeforeMs?: number;
  /** Leaves out the tables no retention list names, and the id indexes. */
  listedOnly?: boolean;
  /** Names every stored day of the tables the usage meter follows. */
  withDays?: boolean;
}>;
type RowsRead = Pick<Parameters<StoredRetentionRepository["countStamps"]>[0], "partitionId"> &
  Readonly<{ projectIds: readonly string[] }>;
type ServerRead = ReadInput & Readonly<{ target: ClickHouseTarget; read: StampsRead }>;
type TableOfServerRead = ServerRead & Readonly<{ table: StoredRetentionTable }>;

type Options = Readonly<{
  stored: StoredRetentionRepository;
  targets: Pick<RetroactiveRetentionRepository, "getProjectTarget">;
  logger?: Pick<Logger, "warn">;
}>;

export class StoredRetentionReadService {
  readonly #logger: Pick<Logger, "warn">;

  static create(options: Options): StoredRetentionReadService {
    return new StoredRetentionReadService(options);
  }

  private constructor(private readonly options: Options) {
    this.#logger = options.logger ?? createLogger("langwatch:data-retention:stored-count");
  }

  /** The projects' stamps on every server that holds them, each unread table named once. */
  async readStamps({ projectIds, deadline, ...input }: ReadInput): Promise<StampsRead> {
    const read: StampsRead = { stamps: [], tables: [], unread: [] };
    const servers = new Map<string, { target: ClickHouseTarget; projectIds: string[] }>();
    for (const projectId of projectIds) {
      try {
        const target = await deadline.settle(() =>
          this.options.targets.getProjectTarget({ projectId }),
        );
        const key = target.organizationId ?? "";
        const server = servers.get(key) ?? { target, projectIds: [] };
        server.projectIds.push(projectId);
        servers.set(key, server);
      } catch (error) {
        this.#refused({ read, deadline, table: null, projectIds: [projectId], error });
      }
    }
    for (const server of servers.values()) {
      await this.#readServer({ ...input, ...server, read, deadline });
    }
    if (deadline.isPast) {
      this.#logger.warn({}, "Stored retention was not read whole within its time");
    }
    return { ...read, unread: unreadByTable(read.unread) };
  }

  async #readServer(input: ServerRead): Promise<void> {
    const { target, projectIds, read, deadline, listedOnly } = input;
    let tables: StoredRetentionTable[];
    try {
      tables = await deadline.settle(({ signal }) =>
        this.options.stored.findTables({ target, signal }),
      );
    } catch (error) {
      this.#refused({ read, deadline, table: null, projectIds, error });
      return;
    }
    const wanted = tables.filter(
      ({ table }) => !listedOnly || (!isIdIndex(table) && retentionClassOfTable(table).isListed),
    );
    for (let start = 0; start < wanted.length; start += TABLES_AT_ONCE) {
      await Promise.all(
        wanted
          .slice(start, start + TABLES_AT_ONCE)
          .map((table) => this.#readTable({ ...input, table })),
      );
    }
  }

  /** The projects `size` to a statement, fewer where that is too large for this table. */
  async #readTable(
    input: TableOfServerRead,
    { size }: { size: number } = { size: PROJECTS_PER_READ },
  ): Promise<void> {
    const { read, deadline } = input;
    const { table, hasDeleteRule } = input.table;
    for (let start = 0; start < input.projectIds.length; start += size) {
      const projectIds = input.projectIds.slice(start, start + size);
      try {
        this.#keep({ ...input, rows: await this.#rowsOf({ ...input, projectIds }) });
        read.tables.push({ table, hasDeleteRule, projectIds });
      } catch (error) {
        if (!(error instanceof StoredRetentionReadOverLimitError)) {
          this.#refused({ read, deadline, table, projectIds, error });
          continue;
        }
        const fewer = FEWER_PROJECTS.find((each) => each < projectIds.length);
        if (fewer) await this.#readTable({ ...input, projectIds }, { size: fewer });
        else await this.#readPartitions({ ...input, projectIds });
      }
    }
  }

  /** One project's rows a partition at a time; unread when one of them could not be read. */
  async #readPartitions(input: TableOfServerRead): Promise<void> {
    const { projectIds, read, deadline, target } = input;
    const { table, hasDeleteRule } = input.table;
    const rows: StoredRetentionStampRow[] = [];
    let failure: { error: unknown } | undefined;
    try {
      const partitionIds = await deadline.settle(({ signal }) =>
        this.options.stored.findPartitions({ target, table, signal }),
      );
      for (const partitionId of partitionIds) {
        try {
          rows.push(...(await this.#rowsOf({ ...input, partitionId })));
        } catch (error) {
          if (!(error instanceof StoredRetentionReadOverLimitError)) throw error;
          failure = { error };
        }
      }
    } catch (error) {
      failure = { error };
    }
    this.#keep({ ...input, rows: mergedStampRows(rows) });
    if (failure) this.#refused({ read, deadline, table, projectIds, ...failure });
    else read.tables.push({ table, hasDeleteRule, projectIds: [...projectIds] });
  }

  /** At most half of the time left for one statement, so a smaller one can still follow it. */
  #rowsOf({
    target,
    table,
    nowMs,
    storedBeforeMs,
    withDays,
    deadline,
    projectIds,
    partitionId,
  }: TableOfServerRead & RowsRead): Promise<StoredRetentionStampRow[]> {
    return deadline.settle(({ signal, leftMs }) =>
      this.options.stored.countStamps({
        target,
        table,
        projectIds,
        nowMs,
        signal,
        maxSeconds: Math.max(1, Math.floor(leftMs / 2_000)),
        withDays: withDays === true && METERED_TABLES.includes(table.table),
        ...(storedBeforeMs === undefined ? {} : { storedBeforeMs }),
        ...(partitionId === undefined ? {} : { partitionId }),
      }),
    );
  }

  #keep({
    read,
    table: { table, hasDeleteRule },
    rows,
  }: Pick<TableOfServerRead, "read" | "table"> & {
    rows: readonly StoredRetentionStampRow[];
  }): void {
    const { retentionClass, isListed } = retentionClassOfTable(table);
    for (const row of rows) {
      read.stamps.push({
        ...row,
        table,
        retentionClass: row.retentionClass ?? retentionClass,
        isListed,
        hasDeleteRule,
      });
    }
  }

  #refused({
    read,
    deadline,
    table,
    projectIds,
    error,
  }: StoredRetentionUnread & Pick<ServerRead, "read" | "deadline"> & { error: unknown }): void {
    read.unread.push({ table, projectIds: [...projectIds] });
    // Past the deadline nothing was asked, so one line at the end stands for them all.
    if (deadline.isPast) return;
    this.#logger.warn(
      { table, projects: projectIds.length, projectId: projectIds[0], error },
      "Stored retention could not be read",
    );
  }
}

function unreadByTable(unread: readonly StoredRetentionUnread[]): StoredRetentionUnread[] {
  return [...groupedBy(unread, ({ table }) => table ?? "")].map(([table, entries]) => ({
    table: table === "" ? null : table,
    projectIds: entries.flatMap(({ projectIds }) => projectIds),
  }));
}
