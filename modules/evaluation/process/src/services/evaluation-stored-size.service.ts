import { setTimeout as wait } from "node:timers/promises";

import { createLogger, type Logger } from "@langwatch/observability";

import type {
  ClickHouseTarget,
  EvaluationStoredSizeRepository,
  PartitionTarget,
  SizeMaterialisation,
  UnstoredPartition,
} from "../repositories/evaluation-stored-size.repository.ts";

const POLL_INTERVAL_MS = 30_000;
const FIRST_POLL_MS = 1_000;
const SHARED_TARGET = "shared";

/** What a dry run would start on one target: the parts it rewrites and what they take on disk. */
export type PendingSizes = Readonly<{
  target: string;
  partitions: number;
  /** Every active part in those partitions: the materialisation touches them all. */
  parts: number;
  unstoredParts: number;
  bytesOnDisk: number;
  /** Bytes in Compact parts, which keep every column in one file and are rewritten in full. */
  compactBytesOnDisk: number;
}>;

/** What the step saves after each partition and returns at the end; dry runs fill `wouldStart`. */
export type StoredSizeProgress = Readonly<{
  done: readonly string[];
  partitionsStored: number;
  wouldStart: readonly PendingSizes[];
}>;

type Progress = { done: string[]; partitionsStored: number; wouldStart: PendingSizes[] };

/**
 * Stores `_size_bytes` in evaluation_runs parts written before goose 00032, one partition at a
 * time per ClickHouse target, so the storage meter reads a stored number instead of recomputing
 * it from Inputs and Details. Spec: modules/evaluation/specs/evaluation-stored-size.feature.
 */
export class EvaluationStoredSizeService {
  /** Each cancelled part already warned of, by target, mutation and text. */
  readonly #warned = new Set<string>();

  private constructor(
    private readonly sizes: EvaluationStoredSizeRepository,
    private readonly pollIntervalMs: number,
    private readonly logger: Pick<Logger, "warn">,
  ) {}

  static create({
    sizes,
    pollIntervalMs = POLL_INTERVAL_MS,
    logger = createLogger("langwatch:evaluation:stored-size"),
  }: {
    sizes: EvaluationStoredSizeRepository;
    pollIntervalMs?: number;
    logger?: Pick<Logger, "warn">;
  }): EvaluationStoredSizeService {
    return new EvaluationStoredSizeService(sizes, pollIntervalMs, logger);
  }

  /**
   * Every target is read again on each run, never skipped from a checkpoint, so a target rebound
   * to another server is checked where it now lives. One target failing does not stop the rest;
   * the run fails after them, naming each.
   */
  async storeEvaluationRunSizes({
    dryRun,
    signal,
    onProgress,
  }: {
    dryRun: boolean;
    signal: AbortSignal;
    onProgress: (progress: StoredSizeProgress) => Promise<void>;
  }): Promise<StoredSizeProgress> {
    const progress: Progress = { done: [], partitionsStored: 0, wouldStart: [] };
    const save = () => onProgress({ ...progress, done: [...progress.done] });
    const failures: string[] = [];
    for (const target of this.sizes.targets()) {
      if (signal.aborted) break;
      try {
        if (!(await this.storeTarget({ target, dryRun, signal, progress, save }))) break;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        failures.push(`[${target.organizationId ?? SHARED_TARGET}] ${reason}`);
      }
    }
    if (failures.length > 0) throw new Error(failures.join(" "));
    return progress;
  }

  /** Stores every unstored partition of one target, saving after each; false when aborted. */
  private async storeTarget({
    target,
    dryRun,
    signal,
    progress,
    save,
  }: {
    target: ClickHouseTarget;
    dryRun: boolean;
    signal: AbortSignal;
    progress: Progress;
    save: () => Promise<void>;
  }): Promise<boolean> {
    const name = target.organizationId ?? SHARED_TARGET;
    const partitions = await this.sizes.findUnstoredPartitions(target);
    if (dryRun) {
      if (partitions.length > 0) progress.wouldStart.push(pending({ name, partitions }));
      return true;
    }
    for (const { partitionId } of partitions) {
      if (signal.aborted) return false;
      if (!(await this.storePartition({ target: { ...target, partitionId }, name, signal }))) {
        return false;
      }
      progress.partitionsStored += 1;
      await save();
    }
    progress.done.push(name);
    await save();
    return true;
  }

  /** Materialises one partition, or waits on the one already running; false when aborted. */
  private async storePartition({
    target,
    name,
    signal,
  }: {
    target: PartitionTarget;
    name: string;
    signal: AbortSignal;
  }): Promise<boolean> {
    const [latest] = await this.sizes.findSizeMaterialisations(target);
    const running = latest !== undefined && !latest.isDone;
    if (running && latest.latestFailReason)
      throw failedMaterialisation({ name, target, mutation: latest });
    if (signal.aborted) return false;
    if (!running) await this.sizes.startSizeMaterialisation(target);
    if (!(await this.finished({ target, name, signal }))) return false;
    // A finished, killed or pruned mutation proves nothing alone: the parts decide.
    const left = (await this.sizes.findUnstoredPartitions(target)).find(
      (partition) => partition.partitionId === target.partitionId,
    );
    if (left) throw partsStillUnstored({ name, target, parts: left.unstoredParts });
    return true;
  }

  /** Polls the newest materialisation until it is done, from a second doubling to the interval. */
  private async finished({
    target,
    name,
    signal,
  }: {
    target: PartitionTarget;
    name: string;
    signal: AbortSignal;
  }): Promise<boolean> {
    let delayMs = Math.min(FIRST_POLL_MS, this.pollIntervalMs);
    while (!signal.aborted) {
      const [latest] = await this.sizes.findSizeMaterialisations(target);
      if (latest === undefined || latest.isDone) return true;
      if (latest.latestFailReason) throw failedMaterialisation({ name, target, mutation: latest });
      this.warnOfCancelledPart({ name, target, mutation: latest });
      await wait(delayMs, undefined, { signal }).catch(() => undefined);
      delayMs = Math.min(delayMs * 2, this.pollIntervalMs);
    }
    return false;
  }

  /** Says once per mutation and text what keeps the wait from ending. */
  private warnOfCancelledPart({
    name,
    target,
    mutation,
  }: {
    name: string;
    target: PartitionTarget;
    mutation: SizeMaterialisation;
  }): void {
    const { mutationId, partsToDo, cancelledPartReason } = mutation;
    const warning = `${name} ${mutationId} ${cancelledPartReason}`;
    if (!cancelledPartReason || this.#warned.has(warning)) return;
    this.#warned.add(warning);
    this.logger.warn(
      {
        table: "evaluation_runs",
        target: name,
        partitionId: target.partitionId,
        mutationId,
        partsToDo,
        reason: cancelledPartReason,
      },
      "ClickHouse cancelled a part of the evaluation run sizes " +
        "and waits to run it again: check that merges are not stopped on the table",
    );
  }
}

function pending({
  name,
  partitions,
}: {
  name: string;
  partitions: readonly UnstoredPartition[];
}): PendingSizes {
  const sum = (field: "parts" | "unstoredParts" | "bytesOnDisk" | "compactBytesOnDisk") =>
    partitions.reduce((total, partition) => total + partition[field], 0);
  return {
    target: name,
    partitions: partitions.length,
    parts: sum("parts"),
    unstoredParts: sum("unstoredParts"),
    bytesOnDisk: sum("bytesOnDisk"),
    compactBytesOnDisk: sum("compactBytesOnDisk"),
  };
}

function partsStillUnstored({
  name,
  target,
  parts,
}: {
  name: string;
  target: PartitionTarget;
  parts: number;
}): Error {
  return new Error(
    `On the ${name} target, partition ${target.partitionId} still has ${parts} evaluation_runs ` +
      "parts without a stored size after the materialisation ended (it may have been killed). " +
      "Retry this step to start another.",
  );
}

function failedMaterialisation({
  name,
  target,
  mutation,
}: {
  name: string;
  target: PartitionTarget;
  mutation: SizeMaterialisation;
}): Error {
  return new Error(
    `ClickHouse could not store evaluation run sizes on the ${name} target, partition ` +
      `${target.partitionId} (mutation ${mutation.mutationId}, ${mutation.partsToDo} parts left): ` +
      `${mutation.latestFailReason}. Fix the cause on the ClickHouse server, then retry this step.`,
  );
}
