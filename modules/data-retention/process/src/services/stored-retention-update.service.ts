/**
 * Sends the repair's updates one at a time and follows each to its end, or says why it cannot.
 * Spec: modules/data-retention/specs/stored-retention-repair.feature
 */
import { generate } from "@langwatch/ksuid";
import type { Logger } from "@langwatch/observability";

import type {
  RepairPart,
  RepairRaise,
  RepairTable,
  StoredRetentionRepairRepository,
} from "../repositories/stored-retention-repair.repository.ts";
import { reasonOf } from "../rules/error-reason.rules.ts";
import { type UpdateCheck, updateCheckOf } from "../rules/stored-retention-loss.rules.ts";
import { findFullDisks, LEAST_FREE_SHARE } from "../rules/stored-retention-repair.rules.ts";
import type { StoredRetentionDeadlineService } from "./stored-retention-deadline.service.ts";
import type { StoredRetentionHoldService } from "./stored-retention-hold.service.ts";

/** Starts each update's id, so an operator finds the repair's own in system.mutations. */
const UPDATE_MARK = "langwatch-retention-repair-";
const UPDATE_POLL_MS = 2_000;
/** ClickHouse keeps a replaced part on disk for 8 minutes. */
const SPACE_POLL_MS = 60_000;
const SPACE_POLLS = 10;
/** A server writes its part log every few seconds by itself. */
const LOG_POLL_MS = 1_000;
const LOG_POLLS = 60;

type Options = Readonly<{
  stored: StoredRetentionRepairRepository;
  hold: Pick<StoredRetentionHoldService, "isSwitchedOn">;
  sleep: (ms: number, signal: AbortSignal) => Promise<unknown>;
  logger: Pick<Logger, "info" | "warn">;
}>;
type Partition = Readonly<{ table: string; partitionId: string }>;
type Update = Partition & Readonly<{ updateId: string }>;
export type StoredRetentionLimits = Readonly<{
  signal: AbortSignal;
  deadline: StoredRetentionDeadlineService;
}>;

/** What the updates of one table did. */
export type TableUpdates = Readonly<{ sent: number; checked: number; lostRows: number }>;

export class StoredRetentionUpdateService {
  readonly #updates = new Map<string, TableUpdates>();
  #mayFlush = true;

  static create(options: Options): StoredRetentionUpdateService {
    return new StoredRetentionUpdateService(options);
  }

  private constructor(private readonly options: Options) {}

  async assertMayWrite({ tables }: { tables: readonly RepairTable[] }): Promise<void> {
    if (!(await this.options.hold.isSwitchedOn())) {
      throw new Error("Hold members' retention rewrites first: the operator switch is not on");
    }
    const withRule = tables.filter(({ hasDeleteRule }) => hasDeleteRule);
    if (withRule.length > 0) {
      const names = withRule.map(({ table }) => table).join(", ");
      throw new Error(
        `An update drops rows past their date while a table has a delete rule: ${names}`,
      );
    }
  }

  updatesOf({ table }: { table: string }): TableUpdates {
    return this.#updates.get(table) ?? { sent: 0, checked: 0, lostRows: 0 };
  }

  /** Lost rows are only seen in the part log, so without it nothing may be written. */
  async assertCanCheck(): Promise<void> {
    const { replicas, readable } = await this.options.stored
      .countPartLogs()
      .catch((error: unknown) => {
        throw new Error(`system.part_log cannot be read: ${reasonOf(error)}`, { cause: error });
      });
    if (readable < replicas) {
      throw new Error(`system.part_log has entries on ${readable} of ${replicas} replicas`);
    }
    this.options.logger.info({ replicas }, "system.part_log can be read on every replica");
  }

  /** Answers false, with nothing sent, when the time limit has passed. */
  async raise({
    partition,
    raises,
    rewriteBytes,
    limits,
  }: {
    partition: Partition;
    raises: readonly RepairRaise[];
    rewriteBytes: number;
    limits: StoredRetentionLimits;
  }): Promise<boolean> {
    return this.#send({
      partition,
      rewriteBytes,
      limits,
      start: ({ updateId }) => this.options.stored.startRaise({ ...partition, raises, updateId }),
    });
  }

  /**
   * Keeps the event log index's rows of every never-expiring event forever: the index holds no
   * event type, so a raise to a project's days would let them expire before their events.
   */
  async keepIndexForever({
    partition,
    rewriteBytes,
    limits,
  }: {
    partition: Partition;
    rewriteBytes: number;
    limits: StoredRetentionLimits;
  }): Promise<boolean> {
    return this.#send({
      partition,
      rewriteBytes,
      limits,
      start: ({ updateId }) => this.options.stored.startKeepingIndexForever({ updateId }),
    });
  }

  async #send({
    partition,
    rewriteBytes,
    limits,
    start,
  }: {
    partition: Partition;
    rewriteBytes: number;
    limits: StoredRetentionLimits;
    start: (input: { updateId: string }) => Promise<void>;
  }): Promise<boolean> {
    const { table } = partition;
    await this.#untilDisksHaveRoom({ partition, rewriteBytes, limits });
    limits.signal.throwIfAborted();
    if (limits.deadline.isPast) return false;
    if (await this.options.stored.hasRunningUpdate({ table })) {
      throw new Error(`Another update still runs on ${table}: run the repair again after it`);
    }
    // Asked again before each update: a deploy or an operator can put a rule back meanwhile.
    await this.assertMayWrite({ tables: await this.#findTable(table) });
    const parts = await this.options.stored.findParts(partition);
    const updateId = `${UPDATE_MARK}${generate("retentionrepair").toString()}`;
    const update = { ...partition, updateId };
    this.options.logger.info(update, "Stored retention update sent");
    this.#count({ table, sent: 1 });
    let gotDeleteRule: boolean;
    try {
      // A send that fails may have reached ClickHouse, so it ends with the same warning.
      await start(update);
      gotDeleteRule = await this.#untilDone({ update, limits });
    } catch (error) {
      throw new Error(
        `${nameOf(update)}: ${reasonOf(error)}. It was not checked for lost rows. ` +
          "It may still run in ClickHouse: keep the delete rules off until system.mutations shows it " +
          "done or it is killed, then run the repair again",
        { cause: error },
      );
    }
    await this.#assertKeptRows({ update, parts, gotDeleteRule, signal: limits.signal });
    return true;
  }

  /** Compares the rows each new part was made from with the rows it holds, on every replica. */
  async #assertKeptRows({
    update,
    parts,
    gotDeleteRule,
    signal,
  }: {
    update: Update;
    parts: readonly RepairPart[];
    gotDeleteRule: boolean;
    signal: AbortSignal;
  }): Promise<void> {
    const rule = gotDeleteRule ? " The table got a delete rule while the update ran." : "";
    const { gaps, rowsBefore, rowsAfter } = await this.#checkOf({ update, parts, signal }).catch(
      (error: unknown) => {
        throw new Error(
          `${nameOf(update)} is done but was not checked for lost rows: ${reasonOf(error)}.${rule}`,
          { cause: error },
        );
      },
    );
    const lostRows = rowsBefore - rowsAfter;
    if (lostRows !== 0) {
      this.#count({ table: update.table, checked: 1, lostRows });
      const { table, partitionId } = update;
      this.options.logger.warn(
        { table, partitionId, updateId: update.updateId, rowsBefore, rowsAfter, lostRows },
        "Stored retention update lost rows",
      );
      throw new Error(
        `${nameOf(update)} lost ${lostRows} rows: ${rowsBefore} before, ${rowsAfter} after in the ` +
          `parts concerned.${rule} No other update is sent`,
      );
    }
    if (gaps.length > 0) {
      throw new Error(
        `${nameOf(update)} is done but was not checked for lost rows: ${gaps.join("; ")}.${rule}`,
      );
    }
    this.#count({ table: update.table, checked: 1 });
    if (gotDeleteRule) {
      throw new Error(`${nameOf(update)} lost no row.${rule} No other update is sent`);
    }
  }

  async #checkOf({
    update,
    parts,
    signal,
  }: {
    update: Update;
    parts: readonly RepairPart[];
    signal: AbortSignal;
  }): Promise<UpdateCheck> {
    await this.#flushPartLogs();
    const read = async () =>
      updateCheckOf({ parts, log: await this.options.stored.findUpdateLog(update) });
    let check = await read();
    for (let poll = 0; poll < LOG_POLLS && check.gaps.length > 0; poll += 1) {
      await this.options.sleep(LOG_POLL_MS, signal);
      check = await read();
    }
    return check;
  }

  /** Only saves waiting for each server's own next write, so a refusal is no error. */
  async #flushPartLogs(): Promise<void> {
    if (!this.#mayFlush) return;
    try {
      await this.options.stored.flushPartLogs();
    } catch (error) {
      this.#mayFlush = false;
      this.options.logger.info(
        { error },
        "system.part_log cannot be flushed: each check waits for the servers to write it",
      );
    }
  }

  #count({ table, ...added }: { table: string } & Partial<TableUpdates>): void {
    const { sent, checked, lostRows } = this.updatesOf({ table });
    this.#updates.set(table, {
      sent: sent + (added.sent ?? 0),
      checked: checked + (added.checked ?? 0),
      lostRows: lostRows + (added.lostRows ?? 0),
    });
  }

  /** Answers whether the table was seen with a delete rule by then. */
  async #untilDone({
    update,
    limits: { signal, deadline },
  }: {
    update: Update;
    limits: StoredRetentionLimits;
  }): Promise<boolean> {
    let seen = await this.#look(update);
    let { gotDeleteRule } = seen;
    while (!seen.isDone) {
      if (deadline.isPast) {
        throw new Error(
          gotDeleteRule
            ? "it still runs at the time limit, and the table got a delete rule meanwhile"
            : "it still runs at the time limit",
        );
      }
      await this.options.sleep(Math.min(UPDATE_POLL_MS, deadline.leftMs), signal);
      seen = await this.#look(update);
      gotDeleteRule ||= seen.gotDeleteRule;
    }
    return gotDeleteRule;
  }

  /** The rule is asked for after the update, so one put back at any time of it is seen. */
  async #look(update: Update): Promise<{ isDone: boolean; gotDeleteRule: boolean }> {
    const isDone = await this.#isDone(update);
    const [asked] = await this.#findTable(update.table);
    return { isDone, gotDeleteRule: asked?.hasDeleteRule ?? false };
  }

  async #isDone({ table, updateId }: Update): Promise<boolean> {
    const { isDone, failReason } = await this.options.stored.findUpdate({ table, updateId });
    if (failReason !== null) throw new Error(`it cannot finish: ${failReason}`);
    return isDone;
  }

  async #findTable(name: string): Promise<RepairTable[]> {
    const tables = await this.options.stored.findTables();
    return tables.filter(({ table }) => table === name);
  }

  async #untilDisksHaveRoom({
    partition: { table, partitionId },
    rewriteBytes,
    limits: { signal, deadline },
  }: {
    partition: Partition;
    rewriteBytes: number;
    limits: StoredRetentionLimits;
  }): Promise<void> {
    const findFull = async () =>
      findFullDisks({ disks: await this.options.stored.findDisks(), rewriteBytes });
    let [full] = await findFull();
    for (let poll = 0; poll < SPACE_POLLS && full && !deadline.isPast; poll += 1) {
      await this.options.sleep(Math.min(SPACE_POLL_MS, deadline.leftMs), signal);
      [full] = await findFull();
    }
    if (!full || deadline.isPast) return;
    throw new Error(
      `${table} partition ${partitionId} needs ${rewriteBytes} bytes and would leave ${full.name} ` +
        `under ${LEAST_FREE_SHARE * 100}% free: it has ${full.freeBytes} of ${full.totalBytes} bytes free`,
    );
  }
}

const nameOf = ({ updateId, table, partitionId }: Update): string =>
  `The update ${updateId} of ${table} partition ${partitionId}`;
