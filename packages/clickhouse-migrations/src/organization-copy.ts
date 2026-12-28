/**
 * Copies one organization's rows from shared to its own server, or back, scoped to its tenant ids.
 * The target pulls them with remote(), or the source pushes them. No password is ever logged.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import { randomUUID } from "node:crypto";

import { type ClickHouseClient, SettingsMap } from "@clickhouse/client";

import { eachAtOnce } from "./each-at-once.ts";
import { mergeTreeEngineOf } from "./merge-tree-engine.ts";
import {
  applyQueryIdOf,
  catchUpStatements,
  COPY_TABLE_ROLES,
  copyQueryPrefix,
  copyTablePrefix,
  type CopyTableRole,
  type CopyTableStatement,
  type CopyTransport,
  directCatchUpStatements,
  quorumSettingsOf,
  replaceStatements,
  runsOnOf,
  stagedBaseOf,
} from "./organization-copy.base.ts";
import { columnsByTableOf, copyCatalogueOf } from "./organization-copy.catalogue.ts";
import {
  COPY_SOURCE_ADDRESS_VARIABLE,
  COPY_TARGET_ADDRESS_VARIABLE,
} from "./organization-copy.config.ts";
import {
  CopyCutShortError,
  CopyFailedError,
  OrganizationCopyRefusedError,
  OrganizationCopyShortfallError,
  redactedCopyFailure,
} from "./organization-copy.errors.ts";
import { assertDeletable, assertFits, bytesOf } from "./organization-copy.fit.ts";
import {
  type AddedRows,
  andAmong,
  anyOf,
  hashOf,
  lackingFrom,
  type LackingRows,
  type MissingRows,
  returnedQueryOf,
  type ReturnedRows,
  rowNameOf,
  withinOf,
} from "./organization-copy.lacking.ts";
import { type LaterRows, laterRowsOf } from "./organization-copy.later.ts";
import type { ServerMemoryGate } from "./organization-copy.memory.ts";
import {
  countFinal,
  countStored,
  IN_ONE_PARTITION,
  KEYS_AT_ONCE,
  keyPartsOf,
  partitionsWith,
  partsFor,
} from "./organization-copy.parts.ts";
import {
  type ReplacedRows,
  countsWithFinal,
  planOrganizationCopy,
  type TableCopyPlan,
} from "./organization-copy.plan.ts";
import {
  everyReplicaOf,
  type ReplicatedDatabase,
  untilEveryReplicaHas,
  untilEveryReplicaServes,
  rowsOf,
} from "./organization-copy.replicas.ts";
import {
  verdictOf,
  type CopySourceAccess,
  type CopyWindow,
  type OrganizationCopyReport,
  type TableCopyReport,
} from "./organization-copy.report.ts";
import { type RepeatSettings, repeatSettingsOf } from "./organization-copy.servers.ts";
import { sourceIdentityRefusal } from "./organization-copy.source-identity.ts";
import { literal, quoted, markedAsOwn } from "./organization-copy.sql.ts";
import {
  isOutOfMemory,
  killStatement,
  unlessAborted,
  untilStatementEnded,
} from "./organization-copy.stop.ts";

/** An insert's memory grows with its block, and customers' statements run beside the copy. */
const COPY_BLOCK_BYTES = String(32 * 1024 * 1024);

/**
 * How many rows a thread reads at once. The server's limits in bytes go by the average row, and do
 * not hold where many large payloads stand together. More rows at once are hardly faster.
 */
const ROWS_AT_ONCE = "128";

/**
 * Long copies keep the HTTP connection alive with progress headers and never time out. A block
 * may hold rows of every week the organization has, and the server's own limit is 100 (Code 252).
 * The TLS handshake between the servers gets 10 seconds, where a busy one misses the default of 1.
 */
const COPY_SETTINGS = {
  send_progress_in_http_headers: 1,
  http_headers_progress_interval_ms: "60000",
  max_execution_time: 0,
  max_partitions_per_insert_block: "0",
  max_block_size: ROWS_AT_ONCE,
  min_insert_block_size_bytes: COPY_BLOCK_BYTES,
  min_insert_block_size_bytes_for_materialized_views: COPY_BLOCK_BYTES,
  connect_timeout_with_failover_secure_ms: 10_000,
} as const;

/** How many rows one delete names. */
const NAMES_AT_ONCE = 1_000;

/** The rows of the partitions named, by the id a partition has on every server. */
const IN_PARTITIONS = "_partition_id IN {partitions:Array(String)}";
/** A pushed insert reaches the target as blocks and is written before it answers. */
const PUSH_SETTINGS = { async_insert: 0, distributed_foreground_insert: 1 } as const;

/** On a Replicated target: a read of a helper table fails rather than miss a quorum insert. */
const CONSISTENT_SETTINGS = { select_sequential_consistency: "1" } as const;

/** A replica may need long to fetch a large part. */
const REPLICAS_WITHIN_MS = 3_600_000;

/** For a few late rows, on a server that serves the organization. */
const ADDED_WITHIN_MS = 3 * 60_000;

type FullCopyPlan = Extract<TableCopyPlan, { action: "copy" }>;
type RefillPlan = Extract<TableCopyPlan, { action: "refill" }>;

interface ApplyingStates {
  added: string[];
  notAdded: string[];
  unknown: string[];
}

/** How long a copy that writes wait for may take. */
export interface CopyLimit {
  /** Ends the copy: no statement begins once it is aborted. */
  readonly signal: AbortSignal;
  /** The longest one statement may take. */
  readonly statementMs: number;
}

export class ClickHouseOrganizationCopy {
  private constructor(
    private readonly options: {
      source: ClickHouseClient;
      target: ClickHouseClient;
      sourceDatabase: string;
      targetDatabase: string;
      access: CopySourceAccess;
      tenantIds: readonly string[];
      window: CopyWindow;
      excluded: readonly string[];
      targetTakesWrites: boolean;
      replaceExisting: boolean;
      again: ReadonlyMap<string, readonly string[]> | undefined;
      say: (line: string) => void;
      refuseExistingRows: boolean;
      targetMigrated: boolean;
      targetCluster: string | undefined;
      push: boolean;
      targetReplicas: number | undefined;
      only: readonly string[] | undefined;
      written: ReadonlyMap<string, readonly string[]>;
      later: ReadonlyMap<string, LaterRows>;
      replaced: ReplacedRows;
      tablesAtOnce: number;
      keysAtOnce: number;
      isComparedLater: boolean;
      limit: CopyLimit | undefined;
      signal: AbortSignal | undefined;
      sourceCluster: string | undefined;
      memory: Pick<ServerMemoryGate, "untilRoom"> | undefined;
      minFreeDiskPercent: number;
    },
  ) {}

  static create(options: {
    source: ClickHouseClient;
    target: ClickHouseClient;
    sourceDatabase: string;
    targetDatabase: string;
    /** How the server that runs the copy dials the other: the source, or the target of a push. */
    access: CopySourceAccess;
    /**
     * The source writes its rows to the target, so nothing connects into the source: how shared
     * fills a managed server, which has no remote() and must not reach it.
     */
    push?: boolean;
    /** The organization's id first, then every one of its project ids. */
    tenantIds: readonly string[];
    window: CopyWindow;
    /** Tables left out by name. */
    excluded?: readonly string[];
    /**
     * False for a target no request or job writes the organization's rows to: a staged server,
     * or shared before the route flips back.
     */
    targetTakesWrites?: boolean;
    /**
     * Deletes the organization's rows from every planned table on the target before a full copy:
     * how a copy back replaces the rows the organization left on shared when it moved.
     */
    replaceExisting?: boolean;
    /**
     * With `replaceExisting`: the partitions the target does not hold yet, by table, as a compare
     * of both servers found them. The rows of its other partitions stay, and are not copied. A
     * table that is not named is copied as a whole.
     */
    again?: ReadonlyMap<string, readonly string[]> | undefined;
    say?: (line: string) => void;
    /**
     * A full copy refuses every table already holding the organization's rows, even one that
     * collapses repeats: copying over old rows would keep rows the source has deleted since.
     */
    refuseExistingRows?: boolean;
    /** The target is migrated by its own deploys, never by the copy: a missing table is refused. */
    targetMigrated?: boolean;
    /**
     * The target's cluster (CLICKHOUSE_CLUSTER), so a catch-up that stopped is resolved from the
     * query log of every replica. Without it only the replica that answers is read, and an insert
     * another replica ran is refused as unknown.
     */
    targetCluster?: string;
    /**
     * The target's replicas, where known: a quorum is then a number, and one replica needs none.
     * A managed server of one replica never answers `insert_quorum = 'auto'`.
     */
    targetReplicas?: number;
    /** The tables written since the last delta, where that is known: no other one is read. */
    only?: readonly string[] | undefined;
    /** The partitions written since the window began, by table: a table named reads no other. */
    written?: ReadonlyMap<string, readonly string[]>;
    /** What the source took after a moment, by table: a table named copies no other row. */
    later?: ReadonlyMap<string, LaterRows>;
    /** What a delta to a target that takes no writes copies again, whatever its time. */
    replaced?: ReplacedRows;
    /** Tables counted and copied beside each other; one unless given. */
    tablesAtOnce?: number;
    /** How many keys a statement that compares both servers' rows holds in memory. */
    keysAtOnce?: number;
    /**
     * Whoever runs the copy compares both servers after it, and copies again a table that differs:
     * the copy then counts nothing it does not decide by, and a catch-up leaves no marks.
     */
    isComparedLater?: boolean;
    /** For a copy that writes wait for. */
    limit?: CopyLimit | undefined;
    /** Once aborted no statement begins, and the insert that runs is ended on its server. */
    signal?: AbortSignal | undefined;
    /** The source's cluster, where a pushed insert is found to end it. */
    sourceCluster?: string | undefined;
    /** Asked before each table is deleted from or copied; a copy that writes wait for has none. */
    memory?: Pick<ServerMemoryGate, "untilRoom"> | undefined;
    /** What a full copy of a table must leave free on each replica's disk; 0 does not ask. */
    minFreeDiskPercent?: number;
  }): ClickHouseOrganizationCopy {
    if (options.tenantIds.length === 0) throw new Error("No tenant ids to copy");
    // An empty id would match rows no organization owns.
    if (options.tenantIds.some((id) => id.trim() === "")) throw new Error("An empty tenant id");
    const windowed = options.window.since !== undefined || options.window.until !== undefined;
    const targetTakesWrites = options.targetTakesWrites ?? true;
    if (options.replaceExisting === true && windowed) {
      throw new Error("Replacing existing rows deletes them all: it takes no --since or --until");
    }
    if (options.replaceExisting === true && targetTakesWrites) {
      throw new Error(
        "Replacing existing rows on a target that takes the organization's writes would drop them",
      );
    }
    return new ClickHouseOrganizationCopy({
      ...options,
      excluded: options.excluded ?? [],
      targetTakesWrites,
      replaceExisting: options.replaceExisting ?? false,
      again: options.again,
      say: options.say ?? (() => undefined),
      refuseExistingRows: options.refuseExistingRows ?? false,
      targetMigrated: options.targetMigrated ?? false,
      targetCluster: options.targetCluster === "" ? undefined : options.targetCluster,
      push: options.push ?? false,
      targetReplicas: options.targetReplicas,
      only: options.only,
      written: options.written ?? new Map(),
      later: options.later ?? new Map(),
      replaced: options.replaced ?? new Map(),
      tablesAtOnce: options.tablesAtOnce ?? 1,
      keysAtOnce: options.keysAtOnce ?? KEYS_AT_ONCE,
      isComparedLater: options.isComparedLater ?? false,
      limit: options.limit,
      signal: options.signal,
      sourceCluster: options.sourceCluster,
      memory: options.memory,
      minFreeDiskPercent: options.minFreeDiskPercent ?? 0,
    });
  }

  private eachTable<Item, Result>(options: {
    items: readonly Item[];
    run: (item: Item) => Promise<Result>;
  }): Promise<Result[]> {
    const run = async (item: Item) => {
      this.options.signal?.throwIfAborted();
      return options.run(item);
    };
    return eachAtOnce({ items: options.items, run, atOnce: this.options.tablesAtOnce });
  }

  /** Whether the target database is Replicated, read by each plan before a helper table is made. */
  private targetReplicated = false;

  /** How each server is told to take a repeated insert, read by each plan before any write. */
  private repeats: Record<"source" | "target", RepeatSettings> = {
    source: { insert_deduplicate: 0 },
    target: { insert_deduplicate: 0 },
  };

  /** What the last plan read from the query log about tables an earlier catch-up stopped on. */
  private recovered: ApplyingStates = { added: [], notAdded: [], unknown: [] };

  /** The plan with each table's counts; writes nothing. A real copy migrates the target first. */
  plan(): Promise<OrganizationCopyReport> {
    return this.planWith({ migrated: this.options.targetMigrated, isCounted: true });
  }

  private async planWith({
    migrated,
    isCounted,
  }: {
    migrated: boolean;
    isCounted: boolean;
  }): Promise<OrganizationCopyReport> {
    this.targetReplicated = await this.databaseIsReplicated();
    this.repeats = await repeatSettingsOf(this.options);
    const targetTables = await columnsByTableOf({
      client: this.options.target,
      database: this.options.targetDatabase,
    });
    const marked = (role: CopyTableRole) => {
      const prefix = copyTablePrefix({ organizationId: this.organizationId(), role });
      return [...targetTables.keys()].flatMap((name) =>
        name.startsWith(prefix) ? [name.slice(prefix.length)] : [],
      );
    };
    const recovered = await this.applyingStates({ tables: marked("applying") });
    const plans = await this.planTables({
      stagedBases: [...marked("base"), ...recovered.notAdded],
      applying: recovered.unknown,
      caughtUp: [...marked("done"), ...recovered.added],
    });
    this.recovered = recovered;
    const tables = await this.eachTable({
      items: plans,
      run: (plan) => this.planReport({ plan, targetTables, migrated, isCounted }),
    });
    const refusals = tables.flatMap((table) =>
      table.verdict === "refused" ? [`${table.plan.table}: ${table.note ?? "refused"}`] : [],
    );
    return { dryRun: true, tables, refusals, shortfalls: [] };
  }

  /**
   * Plans over the migrated target, refuses before writing anything if any table is refused, then
   * copies and verifies. `beforeWrite` runs once the plan is accepted, before the first write, and
   * `beforeRows` once the rows a full copy replaces are deleted, before the first one is copied.
   */
  async copy({
    beforeWrite,
    beforeRows,
  }: {
    beforeWrite?: () => Promise<void>;
    beforeRows?: () => Promise<void>;
  } = {}): Promise<OrganizationCopyReport> {
    const isCounted = !this.options.isComparedLater;
    const planned = await this.planWith({ migrated: true, isCounted });
    if (planned.refusals.length > 0) throw new OrganizationCopyRefusedError(planned);
    await this.probeSource({ planned });
    await this.untilRoom();
    await this.assertTargetTakes({ planned });
    await beforeWrite?.();
    await this.settleApplying();
    if (this.options.again !== undefined) await this.dropHelperTables();
    else if (this.options.replaceExisting) await this.deleteExistingRows({ planned });
    await beforeRows?.();
    const refills = planned.tables.flatMap(({ plan }) => (plan.action === "refill" ? [plan] : []));
    await this.eachTable({
      items: planned.tables,
      run: async ({ plan }) => {
        if (plan.action !== "copy") return;
        await this.untilRoom();
        if (this.windowed()) await this.copyTable({ plan });
        else
          await this.copyInFull({ plan, refills: refills.filter((r) => r.source === plan.table) });
      },
    });
    const tables = await this.eachTable({
      items: planned.tables,
      run: (report) => this.verify({ report }),
    });
    const shortfalls = tables.flatMap((table) =>
      table.plan.action === "copy" && table.verdict === "target has fewer"
        ? [table.plan.table]
        : [],
    );
    const report = { dryRun: false, tables, refusals: [], shortfalls };
    // With no --until, rows the shared server took after the copy began count as a shortfall too.
    const closed = this.options.window.until !== undefined;
    if (closed && shortfalls.length > 0) throw new OrganizationCopyShortfallError(report);
    return report;
  }

  /** Waits for a server's memory, and before the next write learns whether it may go on. */
  private async untilRoom(): Promise<void> {
    const { memory, signal } = this.options;
    signal?.throwIfAborted();
    await memory?.untilRoom(signal);
    signal?.throwIfAborted();
  }

  /**
   * The checks of the tables this copy brings over in full. Their old rows on the target keep
   * their disk space until a merge, so the copied ones have to fit beside them.
   */
  private async assertTargetTakes({ planned }: { planned: OrganizationCopyReport }) {
    const { target: client, targetDatabase: database, targetCluster: cluster } = this.options;
    const { replaceExisting, minFreeDiskPercent: minFreePercent } = this.options;
    const target = { client, database, cluster };
    const full = planned.tables.flatMap(
      ({ plan }): Extract<TableCopyPlan, { action: "copy" | "refill" }>[] => {
        if (plan.action !== "copy" && plan.action !== "refill") return [];
        const isReplaced =
          plan.action === "copy" ? plan.replace || plan.partitions.length > 0 : plan.cleared;
        return isReplaced || !this.windowed() ? [plan] : [];
      },
    );
    const tables = full.map(({ table }) => table);
    if (tables.length === 0) return;
    if (replaceExisting || this.windowed()) await assertDeletable({ target, tables });
    if (minFreePercent === 0) return;
    const rowsByTable = new Map(
      await this.eachTable({
        items: full,
        run: async (plan): Promise<[string, number]> => [
          plan.table,
          await this.countToCopy({ plan }),
        ],
      }),
    );
    const { source, sourceDatabase } = this.options;
    const bytes = await bytesOf({ client: source, database: sourceDatabase, rowsByTable });
    await assertFits({ target, tables, bytes, minFreePercent });
  }

  /** The stored rows a full copy still has to bring over. */
  private async countToCopy({ plan }: { plan: FullCopyPlan | RefillPlan }): Promise<number> {
    const { source: client, sourceDatabase, again } = this.options;
    const partitions = again?.get(plan.table);
    if (partitions === undefined) {
      return this.count({ plan, side: "source", final: false });
    }
    const { where, params } = this.filterOf({ plan, timeColumn: null });
    return countStored({
      client,
      from: `${quoted({ identifier: sourceDatabase })}.${quoted({ identifier: plan.table })}`,
      where: `${where} AND ${IN_PARTITIONS}`,
      params: { ...params, partitions: [...partitions] },
    });
  }

  /**
   * The organization's rows in every planned table, view targets included, deleted before the
   * first insert, so no view adds to a row about to be deleted. Its bases and catch-up marks go
   * too: they describe rows this replacement removes, so no later catch-up may start from them.
   */
  private async deleteExistingRows({ planned }: { planned: OrganizationCopyReport }) {
    await this.dropHelperTables();
    for (const { plan } of planned.tables) {
      if (plan.action === "copy" || plan.action === "refill") {
        await this.deleteOrganizationRows(plan);
      }
    }
  }

  /**
   * Whether the insert of each table a catch-up stopped on reached the target, from the query log
   * by the id it ran under. Only a failure before the insert started proves nothing was written:
   * blocks commit one by one, so a failure while processing is unknown, as is a missing entry.
   */
  private async applyingStates({ tables }: { tables: readonly string[] }): Promise<ApplyingStates> {
    const states: ApplyingStates = { added: [], notAdded: [], unknown: [] };
    if (tables.length === 0) return states;
    const cluster = this.options.targetCluster;
    // ON CLUSTER needs Keeper; the replica that answers flushes its own log either way.
    const flushes = [
      ...(cluster === undefined
        ? []
        : [`SYSTEM FLUSH LOGS ON CLUSTER ${quoted({ identifier: cluster })}`]),
      "SYSTEM FLUSH LOGS",
    ];
    for (const query of flushes) {
      await this.options.target
        .command({ query, clickhouse_settings: COPY_SETTINGS })
        .catch(() => undefined);
    }
    for (const table of tables) {
      const state = await this.applyingStateOf({ table }).catch(() => "unknown" as const);
      if (state === "added") states.added.push(table);
      else if (state === "not added") states.notAdded.push(table);
      else states.unknown.push(table);
    }
    return states;
  }

  private async applyingStateOf({
    table,
  }: {
    table: string;
  }): Promise<"added" | "not added" | "unknown"> {
    const pendingId = await this.pendingIdOf({ table });
    if (pendingId === undefined) return "unknown";
    const cluster = this.options.targetCluster;
    const queryLog = everyReplicaOf({ cluster, table: "system.query_log" });
    const result = await this.options.target.query({
      query: `SELECT toString(type) AS type FROM ${queryLog} WHERE query_id = {id:String} AND type != 'QueryStart' ORDER BY event_time_microseconds DESC LIMIT 1`,
      query_params: { id: applyQueryIdOf({ pendingId }) },
      format: "JSONEachRow",
    });
    const [entry] = await result.json<{ type: string }>();
    if (entry === undefined) return "unknown";
    if (entry.type === "QueryFinish") return "added";
    return entry.type === "ExceptionBeforeStart" ? "not added" : "unknown";
  }

  /** Puts each resolved table back as a base to catch up from, or marks it done. */
  private async settleApplying(): Promise<void> {
    const { added, notAdded } = this.recovered;
    const role = (table: string, of: CopyTableRole) => this.copyTableOf({ table, role: of });
    const statements = [
      ...notAdded.map(
        (table) => `RENAME TABLE ${role(table, "applying")} TO ${role(table, "base")}`,
      ),
      ...added.flatMap((table) => [
        `RENAME TABLE ${role(table, "applying")} TO ${role(table, "done")}`,
        `TRUNCATE TABLE ${role(table, "done")}`,
        `DROP TABLE IF EXISTS ${role(table, "pending")} SYNC`,
      ]),
    ];
    for (const query of statements) {
      this.options.signal?.throwIfAborted();
      await this.options.target.command({ query, clickhouse_settings: COPY_SETTINGS });
    }
  }

  /** Drops every base and catch-up mark of the organization on the target. */
  async dropHelperTables(): Promise<void> {
    const tables = await columnsByTableOf({
      client: this.options.target,
      database: this.options.targetDatabase,
    });
    const prefixes = COPY_TABLE_ROLES.map((role) =>
      copyTablePrefix({ organizationId: this.organizationId(), role }),
    );
    for (const name of tables.keys()) {
      if (!prefixes.some((prefix) => name.startsWith(prefix))) continue;
      this.options.signal?.throwIfAborted();
      await this.options.target.command({
        query: `DROP TABLE IF EXISTS ${this.targetTable({ table: name })} SYNC`,
        clickhouse_settings: COPY_SETTINGS,
      });
    }
  }

  private async databaseIsReplicated(): Promise<boolean> {
    const result = await this.options.target.query({
      query: "SELECT engine FROM system.databases WHERE name = {database:String}",
      query_params: { database: this.options.targetDatabase },
      format: "JSONEachRow",
    });
    const [row] = await result.json<{ engine: string }>();
    return row?.engine === "Replicated";
  }

  /** The engine of the bases and catch-up tables: Replicated where the target database is. */
  private copyTableEngine(): string {
    return mergeTreeEngineOf({ replicated: this.targetReplicated });
  }

  private targetTable({ table }: { table: string }): string {
    return `${quoted({ identifier: this.options.targetDatabase })}.${quoted({ identifier: table })}`;
  }

  private copyTableOf({ table, role }: { table: string; role: CopyTableRole }): string {
    return this.targetTable({
      table: stagedBaseOf({ table, organizationId: this.organizationId(), role }),
    });
  }

  /** The organization's own id, which the task lists before its project ids. */
  private organizationId(): string {
    return this.options.tenantIds[0] ?? "";
  }

  private newQueryId(): string {
    return `${copyQueryPrefix({ organizationId: this.organizationId() })}${randomUUID()}`;
  }

  private windowed(): boolean {
    return this.options.window.since !== undefined || this.options.window.until !== undefined;
  }

  private async planTables({
    stagedBases,
    applying,
    caughtUp,
  }: {
    stagedBases: readonly string[];
    applying: readonly string[];
    caughtUp: readonly string[];
  }): Promise<TableCopyPlan[]> {
    const tables = await copyCatalogueOf({
      client: this.options.source,
      database: this.options.sourceDatabase,
    });
    return planOrganizationCopy({
      tables,
      windowed: this.windowed(),
      excluded: this.options.excluded,
      targetTakesWrites: this.options.targetTakesWrites,
      stagedBases,
      applying,
      caughtUp,
      only: this.options.only,
      replaced: this.options.replaced,
    });
  }

  private async planReport({
    plan,
    targetTables,
    migrated,
    isCounted,
  }: {
    plan: TableCopyPlan;
    targetTables: ReadonlyMap<string, readonly string[]>;
    migrated: boolean;
    isCounted: boolean;
  }): Promise<TableCopyReport> {
    const empty = { sourceRows: null, targetRowsBefore: null, targetRowsAfter: null };
    if (plan.action === "skip") return { plan, ...empty, verdict: "skipped", note: plan.reason };
    if (plan.action === "blocked") return { plan, ...empty, verdict: "refused", note: plan.reason };
    const targetColumns = targetTables.get(plan.table);
    if (targetColumns === undefined) {
      const sourceRows = await this.count({ plan, side: "source" });
      return migrated
        ? {
            plan,
            ...empty,
            sourceRows,
            verdict: "refused",
            note: "missing on the target after migrating it",
          }
        : {
            plan,
            ...empty,
            sourceRows,
            verdict: "planned",
            note: "missing on the target: the copy migrates it first",
          };
    }
    const sourceRows = isCounted ? await this.count({ plan, side: "source" }) : null;
    const targetRowsBefore =
      isCounted || this.isDecidedByRows({ plan })
        ? await this.count({ plan, side: "target", final: false })
        : null;
    const note = this.refusalOf({ plan, targetColumns, targetRowsBefore: targetRowsBefore ?? 0 });
    return {
      plan,
      sourceRows,
      targetRowsBefore,
      targetRowsAfter: null,
      verdict: note === null ? "planned" : "refused",
      note,
    };
  }

  /** Whether rows already on the target can refuse a table, which nothing else would tell. */
  private isDecidedByRows({
    plan,
  }: {
    plan: Extract<TableCopyPlan, { action: "copy" | "refill" }>;
  }): boolean {
    if (this.options.replaceExisting) return false;
    if (plan.action === "refill") return !this.windowed();
    return plan.catchUp === null && !plan.replace && (!plan.repeatable || this.refusesExisting());
  }

  /** Rows already on the target would be counted twice unless the table collapses repeats. */
  private refusalOf({
    plan,
    targetColumns,
    targetRowsBefore,
  }: {
    plan: Extract<TableCopyPlan, { action: "copy" | "refill" }>;
    targetColumns: readonly string[];
    targetRowsBefore: number;
  }): string | null {
    if (plan.action === "copy") {
      const missing = plan.columns.filter((column) => !targetColumns.includes(column));
      if (missing.length > 0)
        return `the target lacks columns ${missing.join(", ")}: migrate it first`;
      if (plan.catchUp !== null || this.options.replaceExisting) return null;
      if (this.refusesExisting() && targetRowsBefore > 0) {
        return `the target already holds ${targetRowsBefore} of the organization's rows: pass --replace-existing to replace them`;
      }
      if (plan.repeatable || plan.replace || targetRowsBefore === 0) return null;
      return `the target already holds ${targetRowsBefore} of these rows and the table does not collapse repeats`;
    }
    if (this.options.replaceExisting || targetRowsBefore === 0 || this.windowed()) return null;
    if (this.refusesExisting()) {
      return `the target already holds ${targetRowsBefore} of the organization's rows: pass --replace-existing to replace them`;
    }
    return `the target already holds ${targetRowsBefore} rows the view would add to again`;
  }

  /** A full copy that leaves no old row of the organization in place on the target. */
  private refusesExisting(): boolean {
    return this.options.refuseExistingRows && !this.windowed();
  }

  /** A table of the dialled server, as the other reads or writes it over the native protocol. */
  private remoteOf({
    table,
    database = this.options.push ? this.options.targetDatabase : this.options.sourceDatabase,
  }: {
    table: string;
    database?: string;
  }): string {
    const { address, secure, user, password } = this.options.access;
    const values = [address, database, table, user, password];
    return `${secure ? "remoteSecure" : "remote"}(${values.map((value) => literal({ value })).join(", ")})`;
  }

  /** How `table`'s rows reach the target: pulled by it, or pushed to it by the source. */
  private transportOf({ table }: { table: string }): CopyTransport {
    const nameOf = (role: "live" | "base" | "pending") =>
      role === "live"
        ? table
        : stagedBaseOf({ table, organizationId: this.organizationId(), role });
    if (!this.options.push) {
      return {
        runsOn: "target",
        source: this.remoteOf({ table }),
        into: (role) => this.targetTable({ table: nameOf(role) }),
        baseRead: this.targetTable({ table: nameOf("base") }),
        liveRead: this.targetTable({ table }),
      };
    }
    const database = quoted({ identifier: this.options.sourceDatabase });
    return {
      runsOn: "source",
      source: `${database}.${quoted({ identifier: table })}`,
      into: (role) => `FUNCTION ${this.remoteOf({ table: nameOf(role) })}`,
      baseRead: this.remoteOf({ table: nameOf("base") }),
      liveRead: this.remoteOf({ table }),
    };
  }

  /**
   * Reads one copied table through remote() before anything is written, so a server that cannot
   * reach the other fails before a replace deletes a row.
   */
  private async probeSource({ planned }: { planned: OrganizationCopyReport }): Promise<void> {
    const first = planned.tables.find(({ plan }) => plan.action === "copy");
    if (first === undefined) return;
    const { source, target, sourceDatabase, targetDatabase, push } = this.options;
    const dialled = push ? target : source;
    const database = push ? targetDatabase : sourceDatabase;
    try {
      const refusal = sourceIdentityRefusal({
        table: first.plan.table,
        address: this.options.access.address,
        direct: await this.tableIdOf({ client: dialled, table: first.plan.table, database }),
        remote: await this.tableIdOf({
          client: push ? source : target,
          table: first.plan.table,
          database,
          from: this.remoteOf({ table: "tables", database: "system" }),
        }),
        side: push
          ? { dialled: "target", variable: COPY_TARGET_ADDRESS_VARIABLE }
          : { dialled: "source", variable: COPY_SOURCE_ADDRESS_VARIABLE },
      });
      if (refusal !== undefined) throw new Error(refusal);
    } catch (error) {
      throw this.redacted({ error, table: first.plan.table });
    }
  }

  /** The id a server gives a table, from its system.tables directly or by remote(). */
  private async tableIdOf({
    client,
    table,
    database,
    from = "system.tables",
  }: {
    client: Pick<ClickHouseClient, "query">;
    table: string;
    database: string;
    from?: string;
  }): Promise<string | undefined> {
    // The whole body is read: a remote read can fail after the response headers went out.
    const result = await client.query({
      query: `SELECT toString(uuid) AS id FROM ${from} WHERE database = {database:String} AND name = {table:String}`,
      query_params: { database, table },
      format: "JSONEachRow",
    });
    const [row] = await result.json<{ id: string }>();
    return row?.id;
  }

  /** Copies a table one partition a statement, so that a failure costs one of them. */
  private async copyInFull({
    plan,
    refills,
  }: {
    plan: FullCopyPlan;
    refills: readonly RefillPlan[];
  }): Promise<void> {
    const { source: client, sourceDatabase, again } = this.options;
    const from = `${quoted({ identifier: sourceDatabase })}.${quoted({ identifier: plan.table })}`;
    const { where, params } = this.filterOf({ plan, timeColumn: null });
    // A sum that a view keeps is right only where each row was added to it once.
    const named = again?.get(plan.table);
    const isWhole = named === undefined || refills.some(({ takesRepeats }) => !takesRepeats);
    try {
      const held = await partitionsWith({ client, from, where, params });
      const partitions = isWhole ? held : held.filter((partition) => named.includes(partition));
      if (again !== undefined && isWhole) await this.deleteWithRefills({ plan, refills });
      if (!isWhole) await this.keepAllBut({ plan, refills, partitions: named });
      let isRowByRow = false;
      for (let next = 0; next < partitions.length;) {
        const partition = partitions[next] ?? "";
        const isStarted = await this.copyPartition({ plan, refills, partition, isRowByRow });
        next = isStarted ? next + 1 : 0;
        isRowByRow ||= !isStarted;
      }
      const kept = isWhole ? 0 : held.length - partitions.length;
      const rest = kept === 0 ? "" : `, ${kept} were there already`;
      this.options.say(`Copied ${plan.table}: ${partitions.length} partitions${rest}`);
    } catch (error) {
      throw this.redacted({ error, table: plan.table });
    }
  }

  /**
   * Copies one partition, and once more row by row where the first try took too much memory. False
   * where the table has to start again, as a view keeps a sum of the rows of the first try.
   */
  private async copyPartition({
    plan,
    refills,
    partition,
    isRowByRow,
  }: {
    plan: FullCopyPlan;
    refills: readonly RefillPlan[];
    partition: string;
    isRowByRow: boolean;
  }): Promise<boolean> {
    const queryId = this.newQueryId();
    const label = `${plan.table}, partition ${partition}`;
    try {
      await this.insertPartition({ plan, partition, isRowByRow, queryId });
      return true;
    } catch (error) {
      // The rows of a server in use are not only the copy's.
      if (isRowByRow || this.options.targetTakesWrites || !isOutOfMemory(error)) {
        throw this.redacted({ error, table: label });
      }
    }
    this.options.say(`Copying ${label} again, one row at a time: it took too much memory`);
    try {
      const { target: client, targetCluster: cluster } = this.options;
      await untilStatementEnded({ client, cluster, queryId });
      if (refills.some(({ takesRepeats }) => !takesRepeats)) {
        await this.deleteWithRefills({ plan, refills });
        return false;
      }
      await this.deletePartitions({ plan, partitions: [partition] });
      await this.insertPartition({ plan, partition, isRowByRow: true });
      return true;
    } catch (error) {
      throw this.redacted({ error, table: label });
    }
  }

  private async insertPartition({
    plan,
    partition,
    isRowByRow,
    queryId,
  }: {
    plan: FullCopyPlan;
    partition: string;
    isRowByRow: boolean;
    queryId?: string;
  }): Promise<void> {
    const { table } = plan;
    const columns = plan.columns.map((identifier) => quoted({ identifier })).join(", ");
    const transport = this.transportOf({ table });
    const { where, params } = this.filterOf({ plan, timeColumn: null });
    const query = `INSERT INTO ${transport.into("live")} (${columns}) SELECT ${columns} FROM ${transport.source} WHERE ${where} AND ${IN_ONE_PARTITION}`;
    await this.untilRoom();
    await this.runStatements({
      table,
      params: { ...params, partition },
      statements: [{ query, ...runsOnOf(transport), isRowByRow }],
      queryId,
    });
  }

  private async deleteWithRefills({
    plan,
    refills,
  }: {
    plan: FullCopyPlan;
    refills: readonly RefillPlan[];
  }): Promise<void> {
    for (const { table, tenantColumn } of [plan, ...refills]) {
      await this.deleteOrganizationRows({ table, tenantColumn });
    }
  }

  private async deletePartitions({
    plan,
    partitions,
  }: {
    plan: FullCopyPlan;
    partitions: readonly string[];
  }): Promise<void> {
    // With no partition named, a delete takes every row.
    if (partitions.length === 0) return;
    const { table, tenantColumn } = plan;
    await this.deleteOrganizationRows({ table, tenantColumn, partitions });
    const { where, params } = this.filterOf({ plan, timeColumn: null });
    const left = await countStored({
      client: this.options.target,
      from: this.targetTable({ table }),
      where: `${where} AND ${IN_PARTITIONS}`,
      params: { ...params, partitions: [...partitions] },
    });
    if (left > 0) throw new Error(`${left} rows are left of what was deleted to be copied again`);
  }

  /**
   * Makes room for the partitions named. An insert that failed may have left rows whose view never
   * wrote them, so the views' tables get the rows of every partition that stays once more.
   */
  private async keepAllBut({
    plan,
    refills,
    partitions,
  }: {
    plan: FullCopyPlan;
    refills: readonly RefillPlan[];
    partitions: readonly string[];
  }): Promise<void> {
    await this.deletePartitions({ plan, partitions });
    if (refills.length === 0) return;
    const { target: client, targetDatabase: database } = this.options;
    const { where, params } = this.filterOf({ plan, timeColumn: null });
    const from = this.targetTable({ table: plan.table });
    const kept = await partitionsWith({ client, from, where, params });
    const views = await rowsOf<{ name: string; query: string; columns: string[] }>({
      client,
      query: `SELECT name, as_select AS query, (SELECT groupArray((c.table, c.name))
          FROM system.columns AS c WHERE c.database = {database:String}) AS all,
          arrayMap(each -> each.2, arrayFilter(each -> each.1 = name, all)) AS columns
        FROM system.tables WHERE database = {database:String} AND has({views:Array(String)}, name)`,
      params: { database, views: refills.map(({ view }) => view) },
    });
    for (const { table, view } of refills) {
      const made = views.find(({ name }) => name === view);
      if (made === undefined) throw new Error(`the target has no view ${view}`);
      const columns = made.columns.map((identifier) => quoted({ identifier })).join(", ");
      for (const partition of kept) {
        await this.untilRoom();
        await client.command({
          query: `INSERT INTO ${this.targetTable({ table })} (${columns}) SELECT ${columns} FROM (${made.query})`,
          clickhouse_settings: {
            ...COPY_SETTINGS,
            ...this.repeats.target,
            // Most views group by what the table is sorted by: their keys then need no memory.
            optimize_aggregation_in_order: 1,
            additional_table_filters: SettingsMap.from({
              // The client quotes the condition as a text and escapes nothing in it.
              [`${database}.${plan.table}`]: `_partition_id = \\'${partition}\\'`,
            }),
          },
        });
      }
    }
  }

  private async copyTable({
    plan,
  }: {
    plan: Extract<TableCopyPlan, { action: "copy" }>;
  }): Promise<void> {
    const columns = plan.columns.map((identifier) => quoted({ identifier })).join(", ");
    const transport = this.transportOf({ table: plan.table });
    const into = `${quoted({ identifier: this.options.targetDatabase })}.${quoted({ identifier: plan.table })}`;
    const { where, params } = this.filterOf({ plan, timeColumn: plan.timeColumn });
    const base = this.copyTableOf({ table: plan.table, role: "base" });
    const pending = this.copyTableOf({ table: plan.table, role: "pending" });
    const applying = this.copyTableOf({ table: plan.table, role: "applying" });
    const done = this.copyTableOf({ table: plan.table, role: "done" });
    const run = (statements: readonly CopyTableStatement[]) =>
      this.runStatements({ table: plan.table, params, statements });
    try {
      if (plan.catchUp !== null) {
        const quotedColumns = plan.columns.map((identifier) => quoted({ identifier }));
        const read = { client: this.options.target, from: base, where, params };
        const isJoined = plan.catchUp.kind === "new-rows";
        const keyParts = isJoined ? this.partsFor(await countStored(read)) : 1;
        if (this.options.isComparedLater) {
          const { catchUp } = plan;
          const gain = { into, base, transport, columns: quotedColumns, where, catchUp, keyParts };
          await run(directCatchUpStatements(gain));
          return;
        }
        await run(
          catchUpStatements({
            into,
            base,
            pending,
            applying,
            done,
            transport,
            columns: quotedColumns,
            where,
            catchUp: plan.catchUp,
            keyParts,
            engine: this.copyTableEngine(),
          }),
        );
        return;
      }
      if (plan.replace && plan.repeatable) {
        await this.replaceByPartition({ plan });
        return;
      }
      if (plan.replace) {
        const marks = [pending, applying, done];
        const engine = this.copyTableEngine();
        const of = { into, base, marks, transport, columns, where, engine };
        await this.replaceWithBase({ plan, params, statements: replaceStatements(of) });
        return;
      }
      if (plan.partitions.length > 0) await this.deleteOrganizationRows(plan);
      const insert = {
        query: `INSERT INTO ${transport.into("live")} (${columns}) SELECT ${columns} FROM ${transport.source} WHERE ${where}`,
        ...runsOnOf(transport),
      };
      try {
        await run([insert]);
      } catch (error) {
        const mayRepeat = plan.repeatable && this.options.limit === undefined;
        if (!mayRepeat || !isOutOfMemory(error)) throw error;
        this.options.say(`Copying ${plan.table} again, one row at a time: it took too much memory`);
        await run([{ ...insert, isRowByRow: true }]);
      }
    } catch (error) {
      throw this.redacted({ error, table: plan.table });
    }
  }

  /**
   * Copies a whole table again, one partition a statement. It keeps no base: its rows may arrive
   * twice, so a later delta needs none.
   */
  private async replaceByPartition({ plan }: { plan: FullCopyPlan }): Promise<void> {
    const { source: client, sourceDatabase } = this.options;
    await this.deleteWithCleared({ plan });
    const from = `${quoted({ identifier: sourceDatabase })}.${quoted({ identifier: plan.table })}`;
    const { where, params } = this.filterOf({ plan, timeColumn: null });
    for (const partition of await partitionsWith({ client, from, where, params })) {
      await this.copyPartition({ plan, refills: [], partition, isRowByRow: false });
    }
  }

  /** Replaces a table and its base, and does both once more where that took too much memory. */
  private async replaceWithBase({
    plan,
    params,
    statements,
  }: {
    plan: FullCopyPlan;
    params: Record<string, unknown>;
    statements: readonly CopyTableStatement[];
  }): Promise<void> {
    const { table } = plan;
    let queryId = "";
    await this.deleteWithCleared({ plan });
    try {
      for (const statement of statements) {
        queryId = this.newQueryId();
        await this.runStatements({ table, params, statements: [statement], queryId });
      }
    } catch (error) {
      if (this.options.limit !== undefined || !isOutOfMemory(error)) throw error;
      this.options.say(`Copying ${table} again, one row at a time: it took too much memory`);
      const { target: client, targetCluster: cluster } = this.options;
      await untilStatementEnded({ client, cluster, queryId });
      await this.deleteWithCleared({ plan });
      const byRow = statements.map((statement) => ({
        ...statement,
        isRowByRow: statement.query.startsWith("INSERT"),
      }));
      await this.runStatements({ table, params, statements: byRow });
    }
  }

  private async deleteWithCleared({ plan }: { plan: FullCopyPlan }): Promise<void> {
    for (const { table, tenantColumn } of [plan, ...plan.clears]) {
      await this.deleteOrganizationRows({ table, tenantColumn });
    }
  }

  /**
   * Adds the rows a live target lacks of the tables named, and says how many there were and how
   * many are left. A table that counts a row twice where it arrives twice is left out.
   */
  async addLacking({ wanted }: { wanted: readonly LackingRows[] }): Promise<AddedRows[]> {
    // Rows the target already holds, which a full copy refuses, are what each row is compared with.
    const planned = await this.planWith({ migrated: true, isCounted: false });
    const plans = new Map(planned.tables.map(({ plan }) => [plan.table, plan]));
    const added = await this.eachTable({
      items: wanted,
      run: async (lacking): Promise<AddedRows[]> => {
        const plan = plans.get(lacking.table);
        if (plan?.action !== "copy" || !plan.repeatable) return [];
        await this.untilRoom();
        try {
          return [await this.addLackingOf({ plan, lacking })];
        } catch (error) {
          throw this.redacted({ error, table: plan.table });
        }
      },
    });
    return added.flat();
  }

  /** How many rows a live target lacks of the tables named. It writes nothing. */
  async countLacking({ wanted }: { wanted: readonly LackingRows[] }): Promise<MissingRows[]> {
    const planned = await this.planWith({ migrated: true, isCounted: false });
    const plans = new Map(planned.tables.map(({ plan }) => [plan.table, plan]));
    const found = await this.eachTable({
      items: wanted,
      run: async (lacking): Promise<MissingRows[]> => {
        const plan = plans.get(lacking.table);
        if (plan?.action !== "copy") return [];
        await this.untilRoom();
        try {
          const { parts, count } = await this.readsOfLacking({ plan, lacking });
          return [{ table: plan.table, rows: await countedIn({ parts, count }) }];
        } catch (error) {
          throw this.redacted({ error, table: plan.table });
        }
      },
    });
    return found.flat();
  }

  /** Deletes again what the live target deleted and a move added after that. */
  async dropReturned({ returned }: { returned: readonly ReturnedRows[] }): Promise<void> {
    const planned = await this.planWith({ migrated: true, isCounted: false });
    for (const each of returned) {
      const plan = planned.tables.find((table) => table.plan.table === each.table)?.plan;
      if (plan?.action !== "copy") continue;
      try {
        await this.dropReturnedOf({ tenantColumn: plan.tenantColumn, returned: each });
      } catch (error) {
        throw this.redacted({ error, table: plan.table });
      }
    }
  }

  private async dropReturnedOf({
    tenantColumn,
    returned,
  }: {
    tenantColumn: string;
    returned: ReturnedRows;
  }): Promise<void> {
    const { table, partitions, deletedSince } = returned;
    const transport = this.transportOf({ table });
    const read = this.besideTheAppOf({ transport, partitions });
    const deleted = await countStored({
      ...read,
      from: transport.liveRead,
      where: `${withinOf(tenantColumn)} AND ${anyOf(deletedSince)}`,
    });
    const hash = hashOf(returned.key);
    const isNamed = `${rowNameOf(returned)} IN {names:Array(String)}`;
    for (const keys of keyPartsOf({ parts: this.partsFor(deleted), hash })) {
      const query = returnedQueryOf({ returned, tenantColumn, transport, keys });
      const rows = await rowsOf<{ name: string }>({ ...read, query });
      for (let from = 0; from < rows.length; from += NAMES_AT_ONCE) {
        const names = rows.slice(from, from + NAMES_AT_ONCE).map(({ name }) => name);
        await this.deleteOrganizationRows({
          table,
          tenantColumn,
          partitions,
          only: { condition: `${anyOf(deletedSince)} AND ${isNamed}`, params: { names } },
        });
      }
    }
  }

  private partsFor(rows: number): number {
    return partsFor({ rows, keysAtOnce: this.options.keysAtOnce });
  }

  /** How a statement that joins the target in use with the other server is read. */
  private besideTheAppOf({
    transport,
    partitions,
  }: {
    transport: CopyTransport;
    partitions: readonly string[];
  }) {
    return {
      client: transport.runsOn === "source" ? this.options.source : this.options.target,
      params: { tenants: [...this.options.tenantIds], partitions: [...partitions] },
      settings: this.targetReplicated ? CONSISTENT_SETTINGS : {},
    };
  }

  /**
   * How the rows a live target lacks are read: one part of the keys after another, as the join
   * holds every key it reads in memory. No part where the source has none that can be late.
   */
  private async readsOfLacking({
    plan: { table, columns: names, tenantColumn },
    lacking,
  }: {
    plan: Extract<TableCopyPlan, { action: "copy" }>;
    lacking: LackingRows;
  }) {
    const transport = this.transportOf({ table });
    const columns = names.map((identifier) => quoted({ identifier })).join(", ");
    const read = this.besideTheAppOf({ transport, partitions: lacking.partitions });
    const { among } = lacking;
    const where = withinOf(tenantColumn);
    const [late, live] = await Promise.all([
      countStored({ ...read, from: transport.source, where: andAmong({ where, among }) }),
      // Of a few late rows, only the live ones with their keys are read.
      among === null ? countStored({ ...read, from: transport.liveRead, where }) : 0,
    ]);
    const hash = hashOf(lacking.key);
    const parts =
      late === 0 ? [] : keyPartsOf({ parts: this.partsFor(Math.max(late, live)), hash });
    const fromOf = (keys: string) =>
      lackingFrom({ lacking, columns, tenantColumn, transport, keys });
    const count = async (keys: string) => {
      const query = `SELECT toUInt32(uniqExact(late_key)) AS rows ${fromOf(keys)}`;
      const [row] = await rowsOf<{ rows: number }>({ ...read, query });
      return row?.rows ?? 0;
    };
    return { transport, columns, read, parts, fromOf, count };
  }

  private async addLackingOf({
    plan,
    lacking,
  }: {
    plan: Extract<TableCopyPlan, { action: "copy" }>;
    lacking: LackingRows;
  }): Promise<AddedRows> {
    const { table } = plan;
    const reads = await this.readsOfLacking({ plan, lacking });
    const { transport, columns, read, parts, fromOf, count } = reads;
    let added = 0;
    for (const keys of parts) {
      const rows = await count(keys);
      if (rows === 0) continue;
      const query = `INSERT INTO ${transport.into("live")} (${columns}) SELECT ${columns} ${fromOf(keys)}`;
      await this.runStatements({
        table,
        params: read.params,
        statements: [{ query, ...runsOnOf(transport), consistent: true }],
      });
      added += rows;
    }
    if (added === 0) return { table, added, left: 0 };
    // The next read may ask a replica that has not fetched these rows yet.
    const server = this.managedServer();
    if (server !== undefined) {
      const work = untilEveryReplicaHas({ server, tables: [table], withinMs: ADDED_WITHIN_MS });
      await unlessAborted({ signal: this.options.signal, work });
    }
    return { table, added, left: await countedIn({ parts, count }) };
  }

  /** Runs one table's statements in order; the catch-up's insert runs under its pending id. */
  private async runStatements({
    table,
    params,
    statements,
    queryId: givenId,
  }: {
    table: string;
    params: Record<string, unknown>;
    statements: readonly CopyTableStatement[];
    /** The id of a single statement, for a caller that asks about it afterwards. */
    queryId?: string | undefined;
  }): Promise<void> {
    for (const statement of statements) {
      const { query, runsOn, apply } = statement;
      const pendingId = apply ? await this.pendingIdOf({ table }) : undefined;
      const { source, target, sourceCluster, targetCluster } = this.options;
      const [client, cluster] =
        runsOn === "source" ? [source, sourceCluster] : [target, targetCluster];
      const queryId =
        pendingId === undefined ? (givenId ?? this.newQueryId()) : applyQueryIdOf({ pendingId });
      const command = {
        query,
        query_params: params,
        query_id: queryId,
        clickhouse_settings: this.settingsOf(statement),
      };
      await this.withinLimit({
        table,
        send: (limits) => client.command({ ...command, ...limits }),
        kill: () => killStatement({ client, cluster, queryId }),
      });
      const { signal } = this.options;
      await unlessAborted({ signal, work: this.untilReplicasFollow({ table, statement }) });
    }
  }

  /**
   * Sends one statement, and gives up on it by itself: a server can wait far longer unasked. One
   * under a limit ends on its server by its own time; without one it is ended there by name.
   */
  private async withinLimit({
    table,
    send,
    kill,
  }: {
    table: string;
    send: (limits: { abort_signal?: AbortSignal }) => Promise<unknown>;
    kill: () => Promise<void>;
  }): Promise<void> {
    const { limit, signal } = this.options;
    signal?.throwIfAborted();
    if (limit === undefined) {
      await send(signal === undefined ? {} : { abort_signal: signal }).catch(async (error) => {
        if (signal?.aborted === true) await kill();
        throw error;
      });
      return;
    }
    limit.signal.throwIfAborted();
    const late = AbortSignal.timeout(limit.statementMs);
    try {
      await send({ abort_signal: AbortSignal.any([limit.signal, late]) });
    } catch (error) {
      if (!late.aborted) throw error;
      throw new CopyCutShortError({ table, withinMs: limit.statementMs });
    }
  }

  /** What the next statement needs of each replica: that it serves a new table or has its rows. */
  private async untilReplicasFollow({
    table,
    statement: { creates, fills },
  }: {
    table: string;
    statement: CopyTableStatement;
  }): Promise<void> {
    const server = this.managedServer();
    const role = creates ?? fills;
    if (server === undefined || role === undefined) return;
    const helper = stagedBaseOf({ table, organizationId: this.organizationId(), role });
    const withinMs = REPLICAS_WITHIN_MS;
    if (creates !== undefined) await untilEveryReplicaServes({ server, table: helper, withinMs });
    else await untilEveryReplicaHas({ server, tables: [helper], withinMs });
  }

  /** A managed target with several replicas, any of which may answer next. */
  private managedServer(): ReplicatedDatabase | undefined {
    const { target, targetDatabase, targetCluster, targetReplicas = 1 } = this.options;
    if (!this.targetReplicated || targetReplicas < 2 || targetCluster === undefined) {
      return undefined;
    }
    return {
      client: target,
      database: targetDatabase,
      cluster: targetCluster,
      replicas: targetReplicas,
    };
  }

  private settingsOf({ runsOn, sync, quorum, consistent, isRowByRow }: CopyTableStatement) {
    const { targetReplicas, limit } = this.options;
    const replicated = this.targetReplicated;
    return {
      ...COPY_SETTINGS,
      // An insert that runs on after its caller left would add its rows to a later copy.
      ...(limit === undefined ? {} : { max_execution_time: limit.statementMs / 1_000 }),
      ...this.repeats[runsOn ?? "target"],
      ...(runsOn === "source" ? PUSH_SETTINGS : {}),
      ...(isRowByRow ? { max_block_size: "1", max_threads: 1 } : {}),
      ...(sync ? { lightweight_deletes_sync: "2" } : {}),
      ...(replicated && quorum ? quorumSettingsOf({ targetReplicas }) : {}),
      ...(replicated && consistent ? CONSISTENT_SETTINGS : {}),
    };
  }

  private pendingIdOf({ table }: { table: string }): Promise<string | undefined> {
    return this.tableIdOf({
      client: this.options.target,
      table: stagedBaseOf({ table, organizationId: this.organizationId(), role: "pending" }),
      database: this.options.targetDatabase,
    });
  }

  /**
   * Marks the organization's rows in one target table as deleted, on every replica. An ALTER would
   * rewrite each part they share with other organizations, as many at once as the server allows
   * and with some hundred MiB of memory each.
   */
  private async deleteOrganizationRows({
    table,
    tenantColumn,
    partitions = [],
    only: rows,
  }: {
    table: string;
    tenantColumn: string;
    /** The only partitions deleted from; every one where none is named. */
    partitions?: readonly string[];
    /** The only rows deleted; every one of the organization where none is named. */
    only?: { readonly condition: string; readonly params: Record<string, unknown> };
  }): Promise<void> {
    const into = `${quoted({ identifier: this.options.targetDatabase })}.${quoted({ identifier: table })}`;
    await this.untilRoom();
    const only = [
      partitions.length === 0 ? "" : ` AND ${IN_PARTITIONS}`,
      rows === undefined ? "" : ` AND ${rows.condition}`,
    ].join("");
    const command = `DELETE FROM ${into} WHERE ${quoted({ identifier: tenantColumn })} IN {tenants:Array(String)}${only}`;
    await this.options.target.command({
      query: markedAsOwn({ command }),
      query_params: {
        tenants: [...this.options.tenantIds],
        partitions: [...partitions],
        ...rows?.params,
      },
      clickhouse_settings: { ...COPY_SETTINGS, lightweight_deletes_sync: "2" },
    });
  }

  private redacted({ error, table }: { error: unknown; table: string }): Error {
    if (error instanceof CopyCutShortError || error instanceof CopyFailedError) return error;
    return redactedCopyFailure({ error, table, password: this.options.access.password });
  }

  private async verify({ report }: { report: TableCopyReport }): Promise<TableCopyReport> {
    const { plan } = report;
    if (plan.action !== "copy" && plan.action !== "refill") return report;
    if (this.options.isComparedLater) return { ...report, verdict: "not compared", note: null };
    if (plan.action === "copy" && plan.catchUp !== null) {
      return {
        ...report,
        verdict: "not compared",
        note: "caught up from the staged base: the target holds rows of its own the source never had",
      };
    }
    if (plan.action === "refill" && this.windowed() && !plan.cleared) {
      return {
        ...report,
        verdict: "not compared",
        note: "a view's rows carry no write time to window by",
      };
    }
    const sourceRows = await this.count({ plan, side: "source" });
    const targetRowsAfter = await this.countAfterCopy({ plan, sourceRows });
    const verdict = verdictOf({ sourceRows, targetRowsAfter });
    const note =
      plan.action === "refill" && verdict === "target has fewer"
        ? "refilled by a view: its rows on shared can outlive their source rows"
        : null;
    return { ...report, sourceRows, targetRowsAfter, verdict, note };
  }

  /** The target's rows, counted again on caught-up replicas where the first count is short. */
  private async countAfterCopy({
    plan,
    sourceRows,
  }: {
    plan: Extract<TableCopyPlan, { action: "copy" | "refill" }>;
    sourceRows: number;
  }): Promise<number> {
    const rows = await this.count({ plan, side: "target" });
    const server = this.managedServer();
    if (rows >= sourceRows || server === undefined) return rows;
    await untilEveryReplicaHas({
      server,
      tables: [plan.table],
      withinMs: REPLICAS_WITHIN_MS,
    });
    return this.count({ plan, side: "target" });
  }

  /** The later rows of a table that takes them beside its own: any other one is read as a whole. */
  private laterOf({
    plan,
  }: {
    plan: Extract<TableCopyPlan, { action: "copy" | "refill" }>;
  }): LaterRows | undefined {
    if (plan.action !== "copy" || !plan.repeatable || plan.replace) return undefined;
    return plan.partitions.length > 0 ? undefined : this.options.later.get(plan.table);
  }

  private filterOf({
    plan,
    timeColumn,
  }: {
    plan: Extract<TableCopyPlan, { action: "copy" | "refill" }>;
    timeColumn: string | null;
  }): { where: string; params: Record<string, unknown> } {
    const clauses = [`${quoted({ identifier: plan.tenantColumn })} IN {tenants:Array(String)}`];
    const params: Record<string, unknown> = { tenants: [...this.options.tenantIds] };
    const { since, until } = this.options.window;
    const partitions = plan.action === "copy" ? plan.partitions : [];
    const later = this.laterOf({ plan });
    if (later !== undefined) {
      return { where: [...clauses, laterRowsOf({ later, timeColumn })].join(" AND "), params };
    }
    if (timeColumn !== null && since !== undefined) {
      const isLater = `${quoted({ identifier: timeColumn })} >= parseDateTime64BestEffort({since:String}, 3, 'UTC')`;
      clauses.push(partitions.length === 0 ? isLater : `(${isLater} OR ${IN_PARTITIONS})`);
      params.since = since;
      params.partitions = [...partitions];
      const written = this.options.written.get(plan.table);
      if (written !== undefined) {
        clauses.push("_partition_id IN {written:Array(String)}");
        params.written = [...written];
      }
    }
    if (timeColumn !== null && until !== undefined) {
      clauses.push(
        `${quoted({ identifier: timeColumn })} < parseDateTime64BestEffort({until:String}, 3, 'UTC')`,
      );
      params.until = until;
    }
    return { where: clauses.join(" AND "), params };
  }

  /** Rows in the filter; with FINAL where the engine collapses rows, so both sides compare. */
  private async count({
    plan,
    side,
    final = true,
  }: {
    plan: Extract<TableCopyPlan, { action: "copy" | "refill" }>;
    side: "source" | "target";
    final?: boolean;
  }): Promise<number> {
    const client = side === "source" ? this.options.source : this.options.target;
    const database = side === "source" ? this.options.sourceDatabase : this.options.targetDatabase;
    const timeColumn = plan.action === "copy" ? plan.timeColumn : null;
    const { where, params } = this.filterOf({ plan, timeColumn });
    const from = `${quoted({ identifier: database })}.${quoted({ identifier: plan.table })}`;
    const read = { client, from, where, params };
    const isFinal = final && countsWithFinal({ engine: plan.engine });
    return isFinal ? countFinal(read) : countStored(read);
  }
}

/** The rows of every part, one part after another. */
async function countedIn({
  parts,
  count,
}: {
  parts: readonly string[];
  count: (keys: string) => Promise<number>;
}): Promise<number> {
  let rows = 0;
  for (const keys of parts) rows += await count(keys);
  return rows;
}
