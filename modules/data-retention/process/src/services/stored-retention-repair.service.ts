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
  RepairRaise,
  RepairTable,
  StoredRetentionRepairRepository,
} from "../repositories/stored-retention-repair.repository.ts";
import { StoredRetentionReadOverLimitError } from "../repositories/stored-retention.repository.ts";
import {
  findFullDisks,
  LEAST_FREE_SHARE,
  type PartitionPlan,
  partitionPlanOf,
} from "../rules/stored-retention-repair.rules.ts";
import type { DataRetentionService } from "./data-retention.service.ts";
import { StoredRetentionDeadlineService } from "./stored-retention-deadline.service.ts";
import type { StoredRetentionHoldService } from "./stored-retention-hold.service.ts";

const UPDATE_POLL_MS = 2_000;
/** ClickHouse keeps a replaced part on disk for 8 minutes. */
const SPACE_POLL_MS = 60_000;
const SPACE_POLLS = 10;
/** A row stored while the update ran is raised by one more. */
const PASSES = 2;
/** Merges replace parts while a partition is read part by part, so it is asked for the new ones. */
const PART_READS = 10;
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
  /** Only these tables; every covered one when left out. */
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
type Limits = Readonly<{ signal: AbortSignal; deadline: StoredRetentionDeadlineService }>;
type RepairInput = Readonly<{
  apply: boolean;
  partition: Partition;
  settings: Settings;
  skipped: Map<string, number>;
  limits: Limits;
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
    apply,
    tables: named,
    partitionId: onlyPartition,
    maxMinutes = MAX_MINUTES,
    signal,
  }: StoredRetentionRepairInput): Promise<StoredRetentionRepairReport> {
    const deadline = StoredRetentionDeadlineService.create({ ms: maxMinutes * 60_000 });
    const limits: Limits = { signal, deadline };
    const tables = await this.#findCoveredTables(named);
    if (apply) await this.#assertMayWrite(tables);
    const partitions: RepairedPartition[] = [];
    const unread: Partition[] = [];
    const skipped = new Map<string, number>();
    for (const { table } of tables) {
      // Read once per table: a setting changed since still only raises rows.
      const settings: Settings = new Map();
      const held = await this.options.stored.findPartitionIds({ table });
      const wanted = held.filter((id) => onlyPartition === undefined || id === onlyPartition);
      for (const partitionId of wanted) {
        const partition = { table, partitionId };
        await this.#attempt({ apply, partition, settings, skipped, limits, partitions, unread });
      }
    }
    return {
      applied: apply,
      tablesWithDeleteRule: tablesWithRule(tables),
      partitions: partitions.filter(({ shortRows }) => shortRows > 0),
      unread,
      skippedProjects: Object.fromEntries(skipped),
    };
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
  }: RepairInput): Promise<RepairedPartition> {
    limits.signal.throwIfAborted();
    const plan = await this.#planOf({ partition, settings });
    for (const [projectId, rows] of plan.skipped) {
      skipped.set(projectId, (skipped.get(projectId) ?? 0) + rows);
    }
    const { shortRows, parts, rewriteBytes } = plan;
    const leftRows = apply ? await this.#raise({ partition, plan, settings, limits }) : shortRows;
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

  async #assertMayWrite(tables: readonly RepairTable[]): Promise<void> {
    if (!(await this.options.hold.isSwitchedOn())) {
      throw new Error("Hold members' retention rewrites first: the operator switch is not on");
    }
    const withRule = tablesWithRule(tables);
    if (withRule.length > 0) {
      throw new Error(
        `An update drops rows past their date while a table has a delete rule: ${withRule.join(", ")}`,
      );
    }
  }

  async #planOf({
    partition,
    settings,
  }: {
    partition: Partition;
    settings: Settings;
  }): Promise<PartitionPlan> {
    const rows = (await this.#rowsOf(partition)).filter(({ projectId }) => projectId !== "");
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
  async #rowsOf(partition: Partition): Promise<RepairPartRows[]> {
    try {
      return await this.options.stored.countPartition(partition);
    } catch (error) {
      if (!(error instanceof StoredRetentionReadOverLimitError)) throw error;
      return this.#rowsByPart({ partition, cause: error });
    }
  }

  async #rowsByPart({
    partition,
    cause,
  }: {
    partition: Partition;
    cause: StoredRetentionReadOverLimitError;
  }): Promise<RepairPartRows[]> {
    const read = new Map<string, RepairPartRows[]>();
    const empty = new Set<string>();
    for (let round = 0; round < PART_READS; round += 1) {
      const parts = await this.options.stored.findParts(partition);
      if (parts.every(({ part }) => read.has(part))) {
        return parts.flatMap(({ part }) => read.get(part) ?? []);
      }
      for (const { part } of parts.filter((each) => !read.has(each.part))) {
        const rows = await this.options.stored.countPartition({ ...partition, part });
        // A replica may not have the part yet: it holds no row when two reads say so.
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
  }: {
    partition: Partition;
    plan: PartitionPlan;
    settings: Settings;
    limits: Limits;
  }): Promise<number> {
    let left = plan;
    for (let pass = 0; pass < PASSES && left.shortRows > 0; pass += 1) {
      for (const raises of left.updates) {
        await this.#untilDisksHaveRoom({ partition, rewriteBytes: left.rewriteBytes, limits });
        await this.#update({ partition, raises, limits });
      }
      left = await this.#planOf({ partition, settings });
    }
    if (left.shortRows > 0) {
      this.#logger.warn(
        { ...partition, leftRows: left.shortRows },
        "Stored rows are still below their setting after the repair",
      );
    }
    return left.shortRows;
  }

  async #update({
    partition,
    raises,
    limits: { signal, deadline },
  }: {
    partition: Partition;
    raises: readonly RepairRaise[];
    limits: Limits;
  }): Promise<void> {
    const { table } = partition;
    signal.throwIfAborted();
    if (await this.options.stored.hasRunningUpdate({ table })) {
      throw new Error(`Another update still runs on ${table}: run the repair again after it`);
    }
    // Asked again before each update: a deploy or an operator can put a rule back meanwhile.
    const tables = await this.options.stored.findTables();
    await this.#assertMayWrite(tables.filter((each) => each.table === table));
    const { updateId } = await this.options.stored.startRaise({ ...partition, raises });
    while (!(await this.#isDone({ partition, updateId }))) {
      if (deadline.isPast) {
        throw new Error(
          `The update ${updateId} of ${table} partition ${partition.partitionId} still runs at the ` +
            "time limit: run the repair again after it",
        );
      }
      await this.#sleep(UPDATE_POLL_MS, signal);
    }
  }

  async #isDone({
    partition: { table, partitionId },
    updateId,
  }: {
    partition: Partition;
    updateId: string;
  }): Promise<boolean> {
    const { isDone, failReason } = await this.options.stored.findUpdate({ table, updateId });
    if (failReason === null) return isDone;
    throw new Error(
      `The update ${updateId} of ${table} partition ${partitionId} cannot finish: ${failReason}`,
    );
  }

  async #untilDisksHaveRoom({
    partition: { table, partitionId },
    rewriteBytes,
    limits: { signal },
  }: {
    partition: Partition;
    rewriteBytes: number;
    limits: Limits;
  }): Promise<void> {
    const findFull = async () =>
      findFullDisks({ disks: await this.options.stored.findDisks(), rewriteBytes });
    let [full] = await findFull();
    for (let poll = 0; poll < SPACE_POLLS && full; poll += 1) {
      await this.#sleep(SPACE_POLL_MS, signal);
      [full] = await findFull();
    }
    if (!full) return;
    throw new Error(
      `${table} partition ${partitionId} needs ${rewriteBytes} bytes and would leave ${full.name} ` +
        `under ${LEAST_FREE_SHARE * 100}% free: it has ${full.freeBytes} of ${full.totalBytes} bytes free`,
    );
  }
}

function tablesWithRule(tables: readonly RepairTable[]): string[] {
  return tables.filter(({ hasDeleteRule }) => hasDeleteRule).map(({ table }) => table);
}
