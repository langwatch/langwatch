import {
  CANCELLED_PART_SQL,
  type ClickHouseQueryClient,
  FAIL_REASON_SQL,
  ID_INDEX_RETENTION_RAISE,
  idIndexRetentionDays,
  idIndexRetentionRaises,
  SHARED_CLICKHOUSE_TARGET,
} from "@langwatch/clickhouse-client";
import {
  RetroactiveMutationInProgressError,
  retentionCategorySchema,
  retroactiveMutationProgressSchema,
  type ResolvedRetention,
  type RetentionCategory,
  type RetroactiveMutationProgress,
} from "@langwatch/data-retention-contract";
import { RETENTION_TABLE_CATEGORY_MAP } from "@langwatch/data-retention-contract/retention-tables";
import {
  EventLogRetention,
  type HoldsRowsToRewrite,
  RETENTION_RAISE_ONLY_ROW_FILTER,
} from "@langwatch/eventing/server";
import { createLogger, type Logger } from "@langwatch/observability";
import { z } from "zod";

import { EVENT_LOG_RETENTION_CLASSIFICATION } from "../../rules/event-log-retention.rules.ts";
import { idIndexCategories } from "../../rules/id-index-categories.rules.ts";
import {
  keepForeverRewriteSchema,
  type ClickHouseTarget,
  type KeepForeverRewrite,
  type RetroactiveRetentionRepository,
} from "../retroactive-retention.repository.ts";
import {
  everyReplicaOf,
  findServerReplicas,
  NoClusterOfReplicasError,
  quoted,
  THIS_DATABASE,
} from "./clickhouse.server-replicas.mapper.ts";

const mutationRowSchema = z
  .object({
    mutationId: z.string(),
    table: z.string(),
    isDone: z.number(),
    // `parts_to_do` is Int64, which ClickHouse's JSON output sends as a string.
    partsToDo: z.coerce.number(),
    createTime: z.string(),
    // Selected only so eventing's rewrite can be read back for its category
    // marker; dropped before a row leaves this repository.
    command: z.string().optional(),
  })
  .strict();

const mutationRowsSchema = z.array(mutationRowSchema);

const keepForeverRowsSchema = z.array(
  z
    .object({
      mutationId: z.string(),
      isDone: z.number(),
      partsToDo: z.number(),
      latestFailReason: z.string(),
      cancelledPartReason: z.string(),
      table: z.string(),
      command: z.string(),
    })
    .transform(({ table, command, ...row }) => ({
      table,
      command,
      rewrite: { ...row, isDone: row.isDone === 1 },
    })),
);

const tenantFilterSql = "position(command, {tenantFilterNeedle:String}) > 0";

const tableNameRowsSchema = z.array(z.object({ name: z.string() }));
// `uniqExact` is UInt64, which ClickHouse's JSON output sends as a string.
const countRowsSchema = z.array(z.object({ total: z.coerce.number() }));
const runningRowsSchema = z.array(z.object({ running: z.coerce.number() }));
const DAY_MS = 86_400_000;
/** A look for rows to rewrite that takes longer is given up, and the rewrite is sent. */
const ROWS_LOOK_SETTINGS = { max_execution_time: 10, max_threads: 4 };

/** Each category's main table, the id one stored item is counted by, and its TTL time column. */
const PAST_RETENTION_COUNT_SOURCE = {
  traces: { table: "trace_summaries", id: "TraceId", time: "OccurredAt" },
  scenarios: { table: "simulation_runs", id: "ScenarioRunId", time: "StartedAt" },
  experiments: { table: "experiment_runs", id: "RunId", time: "StartedAt" },
} as const satisfies Record<RetentionCategory, { table: string; id: string; time: string }>;
const tenantRowsSchema = z.array(z.object({ TenantId: z.string() }));

// ClickHouse stores the command as `WHERE (TenantId = '..')` (25.x), so the needle omits WHERE.
function tenantFilterParams(projectId: string): Record<string, string> {
  const escapedProjectId = projectId.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  return { tenantFilterNeedle: `TenantId = '${escapedProjectId}'` };
}

/**
 * Retention rewrites, over the process's one ClickHouse client. It routes
 * each statement to the tenant's own server, so this repository holds no
 * per-tenant client — every call below names the project it acts for.
 */
export class ClickHouseRetroactiveRetentionRepository implements RetroactiveRetentionRepository {
  #saidCountsOneReplica = false;

  static create(options: {
    clickhouse: ClickHouseQueryClient;
    logger?: Pick<Logger, "warn">;
  }): ClickHouseRetroactiveRetentionRepository {
    const eventLogRetention = EventLogRetention.create({
      client: options.clickhouse,
      classification: EVENT_LOG_RETENTION_CLASSIFICATION,
    });
    return new ClickHouseRetroactiveRetentionRepository(
      options.clickhouse,
      eventLogRetention,
      options.logger ?? createLogger("langwatch:data-retention:retroactive-retention"),
    );
  }

  private constructor(
    private readonly clickhouse: ClickHouseQueryClient,
    private readonly eventLogRetention: EventLogRetention,
    private readonly logger: Pick<Logger, "warn">,
  ) {}

  /**
   * Each id index this repository rewrites itself, with its source's category: the client's
   * declarations, which every installed module made at composition, read when asked.
   */
  private idIndexCategories(): ReadonlyMap<string, RetentionCategory> {
    return idIndexCategories({
      declarations: this.clickhouse.idIndexes().declarations(),
      eventLogIndex: this.eventLogRetention.idIndexTable,
    });
  }

  private isEventingTable(table: string): boolean {
    return this.eventLogRetention.tables.includes(table);
  }

  triggerUpdate(input: {
    projectId: string;
    category: RetentionCategory;
    newRetentionDays: number;
  }): Promise<{ tables: string[] }> {
    return this.rewrite({ ...input, raiseOnly: false });
  }

  raiseRetention(input: {
    projectId: string;
    category: RetentionCategory;
    newRetentionDays: number;
  }): Promise<{ tables: string[] }> {
    return this.rewrite({ ...input, raiseOnly: true });
  }

  private async rewrite(input: {
    projectId: string;
    category: RetentionCategory;
    newRetentionDays: number;
    raiseOnly: boolean;
  }): Promise<{ tables: string[] }> {
    const categoryTables = Object.entries(RETENTION_TABLE_CATEGORY_MAP)
      .filter(([, category]) => category === input.category)
      .map(([table]) => table);
    const categoryIndexes = [...this.idIndexCategories()]
      .filter(([, category]) => category === input.category)
      .map(([index]) => index);
    // Eventing's tables are classified per row, so every category visits them.
    const tables = [
      ...new Set([...categoryTables, ...categoryIndexes, ...this.eventLogRetention.tables]),
    ];

    const activeMutations = await this.getActiveMutations({
      projectId: input.projectId,
      tables,
      category: input.category,
    });

    if (activeMutations.length > 0) {
      throw new RetroactiveMutationInProgressError(activeMutations);
    }

    const holdsRows = await this.rowsLook({ projectId: input.projectId });
    // Once for both of eventing's tables: it raises its own index where the target holds it.
    const eventLogRewrite = {
      tenantId: input.projectId,
      category: input.category,
      retentionDays: input.newRetentionDays,
      holdsRows,
    };
    const eventingTables = input.raiseOnly
      ? await this.eventLogRetention.raiseCategory(eventLogRewrite)
      : await this.eventLogRetention.retainCategory(eventLogRewrite);
    // A later migration creates each index, so a target without one yet skips it.
    const heldIndexes = await this.findHeldTables({
      tenantId: input.projectId,
      tables: categoryIndexes,
    });

    for (const table of categoryTables) {
      if (this.isEventingTable(table)) continue;

      await this.rewriteRows({
        projectId: input.projectId,
        table,
        rowFilter: input.raiseOnly
          ? RETENTION_RAISE_ONLY_ROW_FILTER
          : "_retention_days != {retentionDays:UInt16}",
        retentionDays: input.newRetentionDays,
        holdsRows,
      });
    }

    // An index row spans rows of differing retention, so a rewrite only ever raises it.
    for (const index of heldIndexes) {
      await this.rewriteRows({
        projectId: input.projectId,
        table: index,
        rowFilter: "_retention_days < {retentionDays:UInt16}",
        retentionDays: idIndexRetentionDays(input.newRetentionDays),
        holdsRows,
      });
    }

    return { tables: [...new Set([...categoryTables, ...heldIndexes, ...eventingTables])] };
  }

  /** One update of the project's rows `rowFilter` matches; none is sent when no row does. */
  private async rewriteRows({
    projectId,
    table,
    rowFilter,
    retentionDays,
    holdsRows,
  }: {
    projectId: string;
    table: string;
    rowFilter: string;
    retentionDays: number;
    holdsRows: HoldsRowsToRewrite;
  }): Promise<void> {
    const where = `TenantId = {tenantId:String} AND ${rowFilter}`;
    const params = { tenantId: projectId, retentionDays };
    if (!(await holdsRows({ tenantId: projectId, table, where, params }))) return;
    await this.clickhouse.command({
      tenantId: projectId,
      table,
      kind: "write",
      sql: `ALTER TABLE ${table} UPDATE _retention_days = {retentionDays:UInt16} WHERE ${where}`,
      params,
    });
  }

  /**
   * Whether any replica holds a row a rewrite matches: one replica can lack rows just stored on
   * another, which the update itself would reach. A look that fails answers yes, so it is sent.
   */
  private async rowsLook({ projectId }: { projectId: string }): Promise<HoldsRowsToRewrite> {
    const replicas = await findServerReplicas({
      read: (input) => this.readSystem({ tenantId: projectId, ...input }),
    }).catch(() => null);
    if (replicas === null) return async () => true;
    return async ({ tenantId, table, where, params }) => {
      const everywhere =
        replicas.cluster === null
          ? table
          : `clusterAllReplicas(${quoted(replicas.cluster)}, currentDatabase(), ${table})`;
      try {
        const { rows } = await this.clickhouse.query<unknown>({
          tenantId,
          table,
          kind: "read",
          sql: `SELECT 1 AS held FROM ${everywhere} WHERE ${where} LIMIT 1`,
          params,
          settings: ROWS_LOOK_SETTINGS,
          retryOnTimeout: false,
          // A row of any age may need the new period, and the first one found ends the read.
          SKIP_COLD_SCAN_CHECK: true,
        });
        return rows.length > 0;
      } catch {
        return true;
      }
    };
  }

  /**
   * A replica lists every update of a replicated table but is done with each at its own time, so
   * one counts until all are. A replica that is away fails the count; where no cluster reads them
   * all, the one reached answers alone.
   */
  async countUnfinishedRewrites(input: ClickHouseTarget): Promise<number> {
    const route = { tenantId: "", ...input };
    const countOn = async (mutations: string): Promise<number> => {
      const rows = await this.readSystem({
        ...route,
        table: "system.mutations",
        sql: `
          SELECT toUInt32(max(unfinished)) AS running
          FROM (
            SELECT uniqExact(mutation_id) AS unfinished
            FROM ${mutations}
            WHERE database = ${THIS_DATABASE}
              AND position(command, '_retention_days') > 0
              AND NOT is_done AND NOT is_killed
            GROUP BY table
          )
        `,
      });
      return runningRowsSchema.parse(rows)[0]?.running ?? 0;
    };
    const replicas = await findServerReplicas({
      read: (read) => this.readSystem({ ...route, ...read }),
    }).catch((error: unknown) => {
      if (!(error instanceof NoClusterOfReplicasError)) throw error;
      this.#sayCountsOneReplica({ error });
      return { cluster: null, count: 1 };
    });
    return countOn(everyReplicaOf({ replicas, table: "system.mutations" }));
  }

  /** Once per process: every change counts, and the answer stays the same. */
  #sayCountsOneReplica({ error }: { error: NoClusterOfReplicasError }): void {
    if (this.#saidCountsOneReplica) return;
    this.#saidCountsOneReplica = true;
    this.logger.warn(
      { error },
      "Unfinished stored retention updates are counted on one replica: no cluster reads them all",
    );
  }

  private async readSystem(input: {
    tenantId: string;
    organizationId?: string;
    table: string;
    sql: string;
  }): Promise<unknown[]> {
    const { rows } = await this.clickhouse.query<unknown>({
      ...input,
      kind: "read",
      // System tables carry no tenant column: this asks what the routed server holds and runs.
      SKIP_TENANT_CHECK: true,
    });
    return rows;
  }

  async countPastRetention(input: {
    projectId: string;
    category: RetentionCategory;
    retentionDays: number;
    nowMs: number;
  }): Promise<number> {
    if (input.retentionDays === 0) return 0;
    const { table, id, time } = PAST_RETENTION_COUNT_SOURCE[input.category];
    const { rows } = await this.clickhouse.query<unknown>({
      tenantId: input.projectId,
      table,
      kind: "read",
      sql: `
        SELECT uniqExact(${id}) AS total
        FROM ${table}
        WHERE TenantId = {tenantId:String}
          AND ${time} < fromUnixTimestamp64Milli({cutoffMs:Int64})
          AND (_retention_days = 0 OR _retention_days > {retentionDays:UInt16})
      `,
      params: {
        tenantId: input.projectId,
        retentionDays: input.retentionDays,
        cutoffMs: input.nowMs - input.retentionDays * DAY_MS,
      },
    });
    return countRowsSchema.parse(rows)[0]?.total ?? 0;
  }

  async findMutationProgress(input: { projectId: string }): Promise<RetroactiveMutationProgress[]> {
    const { rows } = await this.clickhouse.query<unknown>({
      tenantId: input.projectId,
      table: "system.mutations",
      kind: "read",
      sql: `
        SELECT
          mutation_id AS mutationId,
          table AS table,
          is_done AS isDone,
          parts_to_do AS partsToDo,
          formatDateTime(create_time, '%Y-%m-%dT%H:%i:%S') AS createTime,
          command AS command
        FROM system.mutations
        WHERE position(command, '_retention_days') > 0
          AND ${tenantFilterSql}
          AND is_done = 0
        ORDER BY create_time DESC
      `,
      params: tenantFilterParams(input.projectId),
      // System.mutations carries no tenant column: the project is matched inside the recorded
      // mutation command instead, which is what tenantFilterSql does.
      SKIP_TENANT_CHECK: true,
    });

    return this.parseRows(rows);
  }

  async killMutation(input: { projectId: string; mutationId: string }): Promise<void> {
    await this.clickhouse.command({
      tenantId: input.projectId,
      table: "system.mutations",
      kind: "write",
      sql: "KILL MUTATION WHERE mutation_id = {mutationId:String} " + `AND ${tenantFilterSql}`,
      params: {
        mutationId: input.mutationId,
        ...tenantFilterParams(input.projectId),
      },
      // KILL MUTATION reads system.mutations, which carries no tenant column: the project is
      // matched inside the recorded mutation command instead, which is what tenantFilterSql does.
      SKIP_TENANT_CHECK: true,
    });
  }

  async getProjectTarget({ projectId }: { projectId: string }): Promise<ClickHouseTarget> {
    const { target, recordedPrivate } = await this.clickhouse.placementOf({
      tenantId: projectId,
    });
    if (recordedPrivate && target === SHARED_CLICKHOUSE_TARGET) {
      throw new Error("The project's own ClickHouse server has no route in this process");
    }
    return target === SHARED_CLICKHOUSE_TARGET ? {} : { organizationId: target };
  }

  keepForeverTargets(): readonly ClickHouseTarget[] {
    return [
      {},
      ...[...this.clickhouse.privateRoutes().keys()].map((organizationId) => ({ organizationId })),
    ];
  }

  async findKeepForeverRewrites(input: ClickHouseTarget): Promise<KeepForeverRewrite[]> {
    const { rows } = await this.clickhouse.query<unknown>({
      tenantId: "",
      ...input,
      table: "system.mutations",
      kind: "read",
      sql: `
        SELECT
          mutation_id AS mutationId,
          is_done AS isDone,
          toUInt32(parts_to_do) AS partsToDo,
          ${FAIL_REASON_SQL} AS latestFailReason,
          ${CANCELLED_PART_SQL} AS cancelledPartReason,
          table AS table,
          command AS command
        FROM system.mutations
        WHERE database = currentDatabase()
          AND table IN {tables:Array(String)}
          AND position(command, '_retention_days = 0') > 0
        ORDER BY create_time DESC
      `,
      params: { tables: this.eventLogRetention.tables },
      // The event log's keep-forever rewrite spans every tenant on a target, so its mutation does
      // too.
      SKIP_TENANT_CHECK: true,
    });
    return keepForeverRowsSchema
      .parse(rows)
      .filter(
        ({ table, command }) =>
          this.eventLogRetention.categoryOfMutation({ table, command }) ===
          EVENT_LOG_RETENTION_CLASSIFICATION.indefiniteClass,
      )
      .map(({ rewrite }) => keepForeverRewriteSchema.parse(rewrite));
  }

  async startKeepForeverRewrite(input: ClickHouseTarget): Promise<void> {
    await this.eventLogRetention.keepIndefiniteRows(input);
  }

  async findHeldIdIndexes(
    input: ClickHouseTarget & { indexes: readonly string[] },
  ): Promise<string[]> {
    const { indexes, ...target } = input;
    return this.findHeldTables({
      tenantId: "",
      ...target,
      tables: this.governedIdIndexes({ indexes, categories: this.idIndexCategories() }),
    });
  }

  async findIdIndexTenantIds(
    input: ClickHouseTarget & { indexes: readonly string[] },
  ): Promise<string[]> {
    const { indexes, ...target } = input;
    const tenantIds = new Set<string>();
    for (const index of this.governedIdIndexes({ indexes, categories: this.idIndexCategories() })) {
      const { rows } = await this.clickhouse.query<unknown>({
        tenantId: "",
        ...target,
        table: index,
        kind: "read",
        sql: `SELECT DISTINCT TenantId FROM ${index}`,
        // Raising a target's index is one pass over every tenant on it, so it lists them all.
        SKIP_TENANT_CHECK: true,
      });
      for (const { TenantId } of tenantRowsSchema.parse(rows)) tenantIds.add(TenantId);
    }
    return [...tenantIds].toSorted((left, right) => left.localeCompare(right));
  }

  async raiseIdIndexRetention(
    input: ClickHouseTarget & {
      indexes: readonly string[];
      retentionByTenant: ReadonlyMap<string, ResolvedRetention>;
    },
  ): Promise<string[]> {
    const { indexes, retentionByTenant, ...target } = input;
    const raised: string[] = [];
    const categories = this.idIndexCategories();
    for (const index of this.governedIdIndexes({ indexes, categories })) {
      if (index === this.eventLogRetention.idIndexTable) {
        raised.push(
          ...(await this.eventLogRetention.raiseIdIndexRetention({ ...target, retentionByTenant })),
        );
        continue;
      }
      const category = categories.get(index);
      if (category === undefined) continue;
      await this.raiseCategoryIdIndex({ target, index, category, retentionByTenant });
      raised.push(index);
    }
    return raised;
  }

  /**
   * One raise over every tenant on the target, each to its own days, never lower; split only when
   * the tenant list passes the URL budget. Each raise rewrites every part of the index.
   */
  private async raiseCategoryIdIndex({
    target,
    index,
    category,
    retentionByTenant,
  }: {
    target: ClickHouseTarget;
    index: string;
    category: RetentionCategory;
    retentionByTenant: ReadonlyMap<string, ResolvedRetention>;
  }): Promise<void> {
    const daysByTenant = new Map(
      [...retentionByTenant].map(([tenantId, retention]) => [tenantId, retention[category]]),
    );
    for (const params of idIndexRetentionRaises({ daysByTenant })) {
      await this.clickhouse.command({
        tenantId: "",
        ...target,
        table: index,
        kind: "write",
        sql: `ALTER TABLE ${index} ${ID_INDEX_RETENTION_RAISE}`,
        params,
        // One raise per ClickHouse target over the tenants it names, which span organizations.
        SKIP_TENANT_CHECK: true,
      });
    }
  }

  /** The named indexes this module raises, in the order named; any other name is dropped. */
  private governedIdIndexes({
    indexes,
    categories,
  }: {
    indexes: readonly string[];
    categories: ReadonlyMap<string, RetentionCategory>;
  }): string[] {
    return [...new Set(indexes)].filter(
      (index) => index === this.eventLogRetention.idIndexTable || categories.has(index),
    );
  }

  /** The subset of `tables` the routed server holds. */
  private async findHeldTables({
    tables,
    ...route
  }: {
    tenantId: string;
    organizationId?: string;
    tables: readonly string[];
  }): Promise<string[]> {
    if (tables.length === 0) return [];
    const { rows } = await this.clickhouse.query<unknown>({
      ...route,
      table: "system.tables",
      kind: "read",
      sql:
        "SELECT name FROM system.tables " +
        "WHERE database = currentDatabase() AND name IN {tables:Array(String)}",
      params: { tables },
      // System.tables carries no tenant column: this asks what the routed server holds.
      SKIP_TENANT_CHECK: true,
    });
    const held = new Set(tableNameRowsSchema.parse(rows).map(({ name }) => name));
    return tables.filter((table) => held.has(table));
  }

  private async getActiveMutations(input: {
    projectId: string;
    tables: string[];
    category: RetentionCategory;
  }): Promise<RetroactiveMutationProgress[]> {
    const { rows } = await this.clickhouse.query<unknown>({
      tenantId: input.projectId,
      table: "system.mutations",
      kind: "read",
      sql: `
        SELECT
          mutation_id AS mutationId,
          table AS table,
          is_done AS isDone,
          parts_to_do AS partsToDo,
          formatDateTime(create_time, '%Y-%m-%dT%H:%i:%S') AS createTime,
          command AS command
        FROM system.mutations
        WHERE table IN {tables:Array(String)}
          AND position(command, '_retention_days') > 0
          AND ${tenantFilterSql}
          AND is_done = 0
      `,
      params: { tables: input.tables, ...tenantFilterParams(input.projectId) },
      // System.mutations carries no tenant column: the project is matched inside the recorded
      // mutation command instead, which is what tenantFilterSql does.
      SKIP_TENANT_CHECK: true,
    });

    return this.parseRows(rows, {
      // Another category's event-log rewrite touches disjoint rows; an
      // unmarked legacy rewrite reads as the table's flat category.
      keepEventLogRow: (category) => category === null || category === input.category,
    });
  }

  private parseRows(
    rows: unknown,
    options?: { keepEventLogRow: (category: RetentionCategory | null) => boolean },
  ): RetroactiveMutationProgress[] {
    return mutationRowsSchema
      .parse(rows)
      .map(({ command, ...row }) => {
        const category = this.categoryForRow(row.table, command);
        return { row, category };
      })
      .filter(
        ({ row, category }) =>
          !this.isEventingTable(row.table) || !options || options.keepEventLogRow(category),
      )
      .map(({ row, category }) =>
        retroactiveMutationProgressSchema.parse({
          ...row,
          isDone: row.isDone === 1,
          category,
        }),
      );
  }

  /** An eventing rewrite's category is its marker's; an unmarked one falls back to the table's. */
  private categoryForRow(table: string, command: string | undefined): RetentionCategory | null {
    const marked = this.eventLogRetention.categoryOfMutation({ table, command });
    const category = retentionCategorySchema.safeParse(marked);
    return category.success ? category.data : this.categoryForTable(table);
  }

  private categoryForTable(table: string): RetentionCategory | null {
    return (
      Object.entries(RETENTION_TABLE_CATEGORY_MAP).find(([name]) => name === table)?.[1] ??
      this.idIndexCategories().get(table) ??
      null
    );
  }
}
