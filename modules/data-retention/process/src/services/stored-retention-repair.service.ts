/**
 * Raises stored rows below their project's setting to it, one partition of one table at a time and
 * every project at once, while no delete rule can drop a rewritten part's rows.
 * Spec: modules/data-retention/specs/stored-retention-repair.feature
 */
import { setTimeout as delay } from "node:timers/promises";

import type { ResolvedRetention } from "@langwatch/data-retention-contract";
import { createLogger, type Logger } from "@langwatch/observability";

import type {
  RepairPartRows,
  RepairTable,
  StoredRetentionRepairRepository,
} from "../repositories/stored-retention-repair.repository.ts";
import { StoredRetentionReadOverLimitError } from "../repositories/stored-retention.repository.ts";
import { reasonOf } from "../rules/error-reason.rules.ts";
import { type PartitionPlan, partitionPlanOf } from "../rules/stored-retention-repair.rules.ts";
import { type RepairResult, repairResultOf } from "../rules/stored-retention-result.rules.ts";
import type { DataRetentionService } from "./data-retention.service.ts";
import { StoredRetentionDeadlineService } from "./stored-retention-deadline.service.ts";
import type { StoredRetentionHoldService } from "./stored-retention-hold.service.ts";
import {
  type StoredRetentionLimits,
  StoredRetentionUpdateService,
} from "./stored-retention-update.service.ts";

/** A row stored while the update ran is raised by one more. */
const PASSES = 2;
/** Merges replace parts while a partition is read part by part, so it is asked for the new ones. */
const PART_READS = 10;
/** Another replica may answer for a part it has not fetched yet. */
const EMPTY_PART_PAUSE_MS = 5_000;
const MAX_MINUTES = 240;

type Options = Readonly<{
  stored: StoredRetentionRepairRepository;
  projects: Pick<DataRetentionService, "getResolvedForProjects">;
  hold: Pick<StoredRetentionHoldService, "isSwitchedOn">;
  sleep?: (ms: number, signal: AbortSignal) => Promise<unknown>;
  logger?: Pick<Logger, "info" | "warn">;
}>;

export type StoredRetentionRepairInput = Readonly<{
  /** Without it the repair only answers what it would do. */
  apply: boolean;
  /** Repairs this organization's own ClickHouse server; the shared servers when left out. */
  organizationId?: string;
  /** Only these tables; when left out, every covered one that has no delete rule. */
  tables?: readonly string[];
  partitionId?: string;
  /** After this long no partition is begun and no update waited for; 240 when left out. */
  maxMinutes?: number;
  signal: AbortSignal;
}>;

export type RepairedPartition = Readonly<{
  table: string;
  partitionId: string;
  shortRows: number;
  parts: number;
  rewriteBytes: number;
  /** Rows still short when the repair left the partition. */
  leftRows: number;
}>;

export type StoredRetentionRepairReport = Readonly<{
  applied: boolean;
  /** Why --apply would be refused, as an update could not be checked for lost rows. */
  whyNotChecked: string | null;
  /** Covered tables that still have a rule deleting rows by date. */
  tablesWithDeleteRule: readonly string[];
  /** Only partitions that held a short row. */
  partitions: readonly RepairedPartition[];
  /** Partitions not read, or not read again after their update: too large, or out of time. */
  unread: readonly Partition[];
  /** Projects with no setting and their rows, which were left as they are. */
  skippedProjects: Readonly<Record<string, number>>;
}>;

type Partition = Readonly<{ table: string; partitionId: string }>;
type Settings = Map<string, ResolvedRetention | null>;
type RepairInput = Readonly<{
  apply: boolean;
  partition: Partition;
  settings: Settings;
  skipped: Map<string, number>;
  limits: StoredRetentionLimits;
  updates: StoredRetentionUpdateService;
}>;

export class StoredRetentionRepairService {
  readonly #logger: Pick<Logger, "info" | "warn">;
  readonly #sleep: (ms: number, signal: AbortSignal) => Promise<unknown>;

  static create(options: Options): StoredRetentionRepairService {
    return new StoredRetentionRepairService(options);
  }

  private constructor(private readonly options: Options) {
    this.#logger = options.logger ?? createLogger("langwatch:data-retention:stored-repair");
    this.#sleep = options.sleep ?? ((ms, signal) => delay(ms, undefined, { signal }));
  }

  async run({
    organizationId,
    ...input
  }: StoredRetentionRepairInput): Promise<StoredRetentionRepairReport> {
    const clickhouseServer = organizationId ?? "shared";
    if (organizationId === undefined) return this.#run({ ...input, clickhouseServer });
    return StoredRetentionRepairService.create({
      ...this.options,
      stored: this.options.stored.onServerOf({ organizationId }),
      // The switch holds rewrites on the shared servers only, so it says nothing about this one.
      hold: { isSwitchedOn: async () => true },
    }).#run({ ...input, clickhouseServer });
  }

  async #run({
    apply,
    tables: named,
    partitionId: onlyPartition,
    maxMinutes = MAX_MINUTES,
    signal,
    clickhouseServer,
  }: Omit<StoredRetentionRepairInput, "organizationId"> & {
    clickhouseServer: string;
  }): Promise<StoredRetentionRepairReport> {
    const updates = StoredRetentionUpdateService.create({
      stored: this.options.stored,
      hold: this.options.hold,
      sleep: this.#sleep,
      logger: this.#logger,
    });
    const deadline = StoredRetentionDeadlineService.create({ ms: maxMinutes * 60_000 });
    const limits: StoredRetentionLimits = { signal, deadline };
    const covered = await this.#findCoveredTables(named);
    const tables = apply && named === undefined ? this.#withoutDeleteRule(covered) : covered;
    if (apply) await updates.assertMayWrite({ tables });
    const whyNotChecked = await this.#whyNotChecked({ apply, updates });
    const partitions: RepairedPartition[] = [];
    const unread: Partition[] = [];
    const skipped = new Map<string, number>();
    const finished = new Set<string>();
    try {
      for (const { table, isEventLogIndex } of tables) {
        // Read once per table: a setting changed since still only raises rows.
        const settings: Settings = new Map();
        const held = await this.options.stored.findPartitionIds({ table });
        if (onlyPartition !== undefined && !held.includes(onlyPartition)) {
          throw new Error(`${table} holds no partition ${onlyPartition}`);
        }
        const wanted = held.filter((id) => onlyPartition === undefined || id === onlyPartition);
        const found = { settings, skipped, partitions, unread };
        for (const partitionId of wanted) {
          await this.#attempt({
            apply,
            partition: { table, partitionId },
            limits,
            updates,
            ...found,
          });
        }
        if (isEventLogIndex) {
          await this.#keepIndexForever({ apply, table, limits, unread, updates });
        }
        finished.add(table);
      }
    } finally {
      // Logged for a run that stops as well: the log may be all an operator has of it.
      this.#logResult({
        result: repairResultOf({
          tables: tables.map(({ table }) => ({
            table,
            isFinished: finished.has(table),
            updates: updates.updatesOf({ table }),
          })),
          partitions,
          unread,
        }),
        apply,
        clickhouseServer,
        tablesWithDeleteRule: covered.flatMap((each) => (each.hasDeleteRule ? [each.table] : [])),
        skippedProjects: Object.fromEntries(skipped),
      });
    }
    return {
      applied: apply,
      whyNotChecked,
      tablesWithDeleteRule: covered
        .filter(({ hasDeleteRule }) => hasDeleteRule)
        .map(({ table }) => table),
      partitions: partitions.filter(({ shortRows }) => shortRows > 0),
      unread,
      skippedProjects: Object.fromEntries(skipped),
    };
  }

  /** Refuses to write what could not be checked afterwards; a plan only says so. */
  async #whyNotChecked({
    apply,
    updates,
  }: {
    apply: boolean;
    updates: StoredRetentionUpdateService;
  }): Promise<string | null> {
    try {
      await updates.assertCanCheck();
      return null;
    } catch (error) {
      if (apply) throw error;
      this.#logger.warn({ error }, "Lost rows could not be seen, so --apply would be refused");
      return reasonOf(error);
    }
  }

  #logResult({
    result: { tables, ...total },
    apply,
    ...run
  }: {
    result: RepairResult;
    apply: boolean;
    clickhouseServer: string;
    tablesWithDeleteRule: readonly string[];
    skippedProjects: Record<string, number>;
  }): void {
    for (const table of tables) {
      this.#logger.info({ ...table, applied: apply }, "Stored retention table result");
    }
    const about = { ...total, applied: apply, ...run };
    const { shortRowsLeft, lostRows, isComplete } = total;
    if (!apply) {
      this.#logger.info(about, `Stored retention repair planned: ${shortRowsLeft} short rows`);
      return;
    }
    const outcome = `${shortRowsLeft} short rows left, ${lostRows} rows lost`;
    if (isComplete) this.#logger.info(about, `Stored retention repair complete: ${outcome}`);
    else this.#logger.warn(about, `Stored retention repair NOT complete: ${outcome} so far`);
  }

  /** Without --apply it only logs what this last update of the index can rewrite at most. */
  async #keepIndexForever({
    apply,
    table,
    limits,
    unread,
    updates,
  }: {
    apply: boolean;
    table: string;
    limits: StoredRetentionLimits;
    unread: Partition[];
    updates: StoredRetentionUpdateService;
  }): Promise<void> {
    // The index has one partition.
    const partition = { table, partitionId: "all" };
    const parts = await this.options.stored.findParts(partition);
    const rewriteBytes = parts.reduce((total, part) => total + part.rewriteBytes, 0);
    this.#logger.info(
      { ...partition, mostRewriteBytes: rewriteBytes, applied: apply },
      "The index rows of never-expiring events are kept forever by one more update",
    );
    if (!apply) return;
    const isSent = await updates.keepIndexForever({ partition, rewriteBytes, limits });
    const isNamed = unread.some((each) => each.table === table);
    if (!isSent && !isNamed) unread.push(partition);
  }

  /** Repairs one partition, or names it as unread when it is too large or the time is over. */
  async #attempt({
    partitions,
    unread,
    ...input
  }: RepairInput & { partitions: RepairedPartition[]; unread: Partition[] }): Promise<void> {
    const { partition, limits } = input;
    try {
      if (limits.deadline.isPast) unread.push(partition);
      else partitions.push(await this.#repair(input));
    } catch (error) {
      if (!(error instanceof StoredRetentionReadOverLimitError)) throw error;
      unread.push(partition);
      this.#logger.warn({ ...partition, error }, "Stored retention partition could not be read");
    }
  }

  /** Counts one partition, and raises its short rows when the repair is applied. */
  async #repair({
    apply,
    partition,
    settings,
    skipped,
    limits,
    updates,
  }: RepairInput): Promise<RepairedPartition> {
    limits.signal.throwIfAborted();
    const plan = await this.#planOf({ partition, settings, limits });
    for (const [projectId, rows] of plan.skipped) {
      skipped.set(projectId, (skipped.get(projectId) ?? 0) + rows);
    }
    const { shortRows, parts, rewriteBytes } = plan;
    const leftRows = apply
      ? await this.#raise({ partition, plan, settings, limits, updates })
      : shortRows;
    const repaired = { ...partition, shortRows, parts, rewriteBytes, leftRows };
    if (shortRows > 0) {
      this.#logger.info({ ...repaired, applied: apply }, "Stored retention partition read");
    }
    return repaired;
  }

  async #findCoveredTables(named: readonly string[] | undefined): Promise<RepairTable[]> {
    const covered = await this.options.stored.findTables();
    if (named === undefined) return covered;
    const unknown = named.filter((name) => !covered.some(({ table }) => table === name));
    if (unknown.length > 0) {
      throw new Error(`The repair does not cover ${unknown.join(", ")}`);
    }
    return covered.filter(({ table }) => named.includes(table));
  }

  /** An update of a table with a delete rule drops its rows past their date: it is left alone. */
  #withoutDeleteRule(covered: readonly RepairTable[]): RepairTable[] {
    const left = covered.filter(({ hasDeleteRule }) => hasDeleteRule).map(({ table }) => table);
    if (left.length > 0) {
      this.#logger.warn({ tables: left }, "These tables have a delete rule and are not repaired");
    }
    const tables = covered.filter(({ hasDeleteRule }) => !hasDeleteRule);
    if (tables.length === 0) throw new Error("Every table has a delete rule: nothing is repaired");
    return tables;
  }

  async #planOf({
    partition,
    settings,
    limits,
  }: {
    partition: Partition;
    settings: Settings;
    limits: StoredRetentionLimits;
  }): Promise<PartitionPlan> {
    const rows = (await this.#rowsOf({ partition, limits })).filter(
      ({ projectId }) => projectId !== "",
    );
    const parts = await this.options.stored.findParts(partition);
    const projectIds = new Set(rows.map(({ projectId }) => projectId));
    const unread = [...projectIds].filter((projectId) => !settings.has(projectId));
    if (unread.length > 0) {
      const read = await this.options.projects.getResolvedForProjects({ projectIds: unread });
      for (const projectId of unread) settings.set(projectId, read.get(projectId) ?? null);
    }
    const resolved = new Map(
      [...settings].flatMap(([projectId, days]) => (days === null ? [] : [[projectId, days]])),
    );
    return partitionPlanOf({ table: partition.table, rows, parts, resolved });
  }

  /** The partition's rows in one read, or a part at a time when that is too large. */
  async #rowsOf({
    partition,
    limits,
  }: {
    partition: Partition;
    limits: StoredRetentionLimits;
  }): Promise<RepairPartRows[]> {
    try {
      return await this.options.stored.countPartition(partition);
    } catch (error) {
      if (!(error instanceof StoredRetentionReadOverLimitError)) throw error;
      return this.#rowsByPart({ partition, limits, cause: error });
    }
  }

  async #rowsByPart({
    partition,
    limits: { signal, deadline },
    cause,
  }: {
    partition: Partition;
    limits: StoredRetentionLimits;
    cause: StoredRetentionReadOverLimitError;
  }): Promise<RepairPartRows[]> {
    const read = new Map<string, RepairPartRows[]>();
    const empty = new Set<string>();
    for (let round = 0; round < PART_READS; round += 1) {
      const parts = await this.options.stored.findParts(partition);
      if (parts.every(({ part }) => read.has(part))) {
        return parts.flatMap(({ part }) => read.get(part) ?? []);
      }
      const unread = parts.filter(({ part }) => !read.has(part));
      const isAskedAgain = unread.some(({ part }) => empty.has(part));
      if (isAskedAgain) await this.#sleep(Math.min(EMPTY_PART_PAUSE_MS, deadline.leftMs), signal);
      for (const { part } of unread) {
        signal.throwIfAborted();
        if (deadline.isPast) throw cause;
        const rows = await this.options.stored.countPartition({ ...partition, part });
        // A replica may not have the part yet: two empty reads, a pause apart, mean no row.
        if (rows.length > 0 || empty.has(part)) read.set(part, rows);
        else empty.add(part);
      }
    }
    throw cause;
  }

  /** Answers the rows still short once the partition's updates are done. */
  async #raise({
    partition,
    plan,
    settings,
    limits,
    updates,
  }: {
    partition: Partition;
    plan: PartitionPlan;
    settings: Settings;
    limits: StoredRetentionLimits;
    updates: StoredRetentionUpdateService;
  }): Promise<number> {
    let left = plan;
    let isInTime = true;
    for (let pass = 0; pass < PASSES && left.shortRows > 0 && isInTime; pass += 1) {
      const { rewriteBytes } = left;
      for (const raises of left.updates) {
        isInTime &&= await updates.raise({ partition, raises, rewriteBytes, limits });
      }
      left = await this.#planOf({ partition, settings, limits });
    }
    if (left.shortRows > 0) {
      this.#logger.warn(
        { ...partition, leftRows: left.shortRows },
        "Stored rows are still below their setting after the repair",
      );
    }
    return left.shortRows;
  }
}
