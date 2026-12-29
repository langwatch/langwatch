/**
 * Sends the repair's updates one at a time and follows each to its end, or says why it cannot.
 * Spec: modules/data-retention/specs/stored-retention-repair.feature
 */
import { generate } from "@langwatch/ksuid";
import type { Logger } from "@langwatch/observability";

import type {
  RepairRaise,
  RepairTable,
  StoredRetentionRepairRepository,
} from "../repositories/stored-retention-repair.repository.ts";
import { findFullDisks, LEAST_FREE_SHARE } from "../rules/stored-retention-repair.rules.ts";
import type { StoredRetentionDeadlineService } from "./stored-retention-deadline.service.ts";
import type { StoredRetentionHoldService } from "./stored-retention-hold.service.ts";

/** Starts each update's id, so an operator finds the repair's own in system.mutations. */
const UPDATE_MARK = "langwatch-retention-repair-";
const UPDATE_POLL_MS = 2_000;
/** ClickHouse keeps a replaced part on disk for 8 minutes. */
const SPACE_POLL_MS = 60_000;
const SPACE_POLLS = 10;

type Options = Readonly<{
  stored: StoredRetentionRepairRepository;
  hold: Pick<StoredRetentionHoldService, "isSwitchedOn">;
  sleep: (ms: number, signal: AbortSignal) => Promise<unknown>;
  logger: Pick<Logger, "info">;
}>;
type Partition = Readonly<{ table: string; partitionId: string }>;
type Update = Partition & Readonly<{ updateId: string }>;
export type StoredRetentionLimits = Readonly<{
  signal: AbortSignal;
  deadline: StoredRetentionDeadlineService;
}>;

export class StoredRetentionUpdateService {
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
    const updateId = `${UPDATE_MARK}${generate("retentionrepair").toString()}`;
    const update = { ...partition, updateId };
    this.options.logger.info(update, "Stored retention update sent");
    try {
      // A send that fails may have reached ClickHouse, so it ends with the same warning.
      await start(update);
      await this.#untilDone({ update, limits });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `The update ${update.updateId} of ${table} partition ${partition.partitionId}: ${reason}. ` +
          "It may still run in ClickHouse: keep the delete rules off until system.mutations shows it " +
          "done or it is killed, then run the repair again",
        { cause: error },
      );
    }
    return true;
  }

  async #untilDone({
    update,
    limits: { signal, deadline },
  }: {
    update: Update;
    limits: StoredRetentionLimits;
  }): Promise<void> {
    while (!(await this.#isDone(update))) {
      if (deadline.isPast) throw new Error("it still runs at the time limit");
      await this.options.sleep(Math.min(UPDATE_POLL_MS, deadline.leftMs), signal);
    }
  }

  async #isDone({ table, updateId }: Update): Promise<boolean> {
    const { isDone, failReason } = await this.options.stored.findUpdate({ table, updateId });
    if (failReason !== null) throw new Error(`it cannot finish: ${failReason}`);
    // Asked after the update's end too, so a rule put back at any time of it is seen.
    const [asked] = await this.#findTable(table);
    if (!asked?.hasDeleteRule) return isDone;
    throw new Error(
      "the table got a delete rule while it ran, so rows past their date may be gone",
    );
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
