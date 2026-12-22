import { setTimeout as wait } from "node:timers/promises";

import { createLogger } from "@langwatch/observability";
import { z } from "zod";

import type {
  EvalResultsFillRepository,
  EvalResultsFillTarget,
} from "../repositories/eval-results-fill.repository.ts";

/** Past this many slices of one partition a too-large copy fails like any other. */
const MAX_SLICES = 64;
const MAX_RETRIES = 5;
const FIRST_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;

const logger = createLogger("langwatch:instant-eval:eval-results-fill");

/** What the step saves after each partition and returns at the end; a dry run fills `wouldCopy`. */
export type EvalResultsFillProgress = Readonly<{
  /** The targets copied and marked filled. */
  done: readonly string[];
  /** Per unfinished target, the partitions already copied. */
  copied: Readonly<Record<string, readonly string[]>>;
  /** The targets that failed this run; the next run tries them again. */
  failed: readonly string[];
  wouldCopy: number;
}>;

/**
 * Fills `eval_results_by_question` from the eval_results rows older than its view, one source
 * partition at a time, halving a partition into hash slices when it is too large, then marks
 * each ClickHouse target filled, after which recall reads the copy alone.
 * @see modules/instant-eval/specs/instant-eval-results.feature
 */
export class EvalResultsFillService {
  private constructor(
    private readonly copies: EvalResultsFillRepository,
    private readonly sleep: (ms: number) => Promise<unknown>,
  ) {}

  static create({
    copies,
    sleep = wait,
  }: {
    copies: EvalResultsFillRepository;
    sleep?: (ms: number) => Promise<unknown>;
  }): EvalResultsFillService {
    return new EvalResultsFillService(copies, sleep);
  }

  async fill({
    dryRun,
    signal,
    resumeFrom,
    onProgress,
  }: {
    dryRun: boolean;
    signal: AbortSignal;
    resumeFrom: unknown;
    onProgress: (progress: EvalResultsFillProgress) => Promise<void>;
  }): Promise<EvalResultsFillProgress> {
    const resumed = progressOf(resumeFrom);
    const done = [...resumed.done];
    const copied = new Map(
      Object.entries(resumed.copied).map(([key, partitions]) => [key, [...partitions]]),
    );
    const failed: string[] = [];
    let wouldCopy = 0;
    const progress = () => ({ done, copied: Object.fromEntries(copied), failed, wouldCopy });
    for (const target of this.copies.targets()) {
      if (signal.aborted) return progress();
      if (done.includes(target.key)) continue;
      try {
        if (dryRun) {
          wouldCopy += await this.uncopied({ target, copied: copied.get(target.key) ?? [] });
          continue;
        }
        const finished = copied.get(target.key) ?? [];
        copied.set(target.key, finished);
        await this.fillTarget({ target, finished, signal, save: () => onProgress(progress()) });
        if (signal.aborted) return progress();
        done.push(target.key);
        copied.delete(target.key);
        await onProgress(progress());
      } catch (error) {
        logger.warn({ error, target: target.key }, "Instant Evals results copy failed on a target");
        failed.push(target.key);
      }
    }
    if (failed.length > 0) {
      await onProgress(progress());
      throw new Error(`Instant Evals results copy failed on target(s): ${failed.join(", ")}`);
    }
    return progress();
  }

  /** How many of the target's partitions are not copied yet, for a dry run. */
  private async uncopied({
    target,
    copied,
  }: {
    target: EvalResultsFillTarget;
    copied: readonly string[];
  }): Promise<number> {
    if (await this.copies.isFilled({ target })) return 0;
    const partitions = await this.copies.partitions({ target });
    return partitions.filter((partition) => !copied.includes(partition)).length;
  }

  /**
   * Copies every partition not copied yet, erases from the copy the traces deleted meanwhile,
   * realigns its retention, then marks the target; stops early when aborted. A marked target is
   * still swept and realigned: a previous release erases and restamps eval_results alone.
   */
  private async fillTarget({
    target,
    finished,
    signal,
    save,
  }: {
    target: EvalResultsFillTarget;
    /** The partitions already copied; each one copied now is added. */
    finished: string[];
    signal: AbortSignal;
    save: () => Promise<void>;
  }): Promise<void> {
    const filled = await this.copies.isFilled({ target });
    const partitions = filled ? [] : await this.copies.partitions({ target });
    for (const partition of partitions) {
      if (signal.aborted) return;
      if (finished.includes(partition)) continue;
      await this.copyPartition({ target, partition });
      finished.push(partition);
      await save();
    }
    if (signal.aborted) return;
    await this.copies.eraseDeletedTraces({ target });
    await this.copies.realignRetention({ target });
    if (!filled) await this.copies.markFilled({ target });
  }

  /**
   * Copies one partition, doubling its slices on a too-large copy and starting it over: a slice
   * copied again changes nothing. Any other error backs off and retries, then gives up.
   */
  private async copyPartition({
    target,
    partition,
  }: {
    target: EvalResultsFillTarget;
    partition: string;
  }): Promise<void> {
    let slices = 1;
    let failures = 0;
    for (let slice = 0; slice < slices;) {
      const result = await this.copies.copy({ target, partition, slice, slices });
      if (result.ok) {
        slice += 1;
        continue;
      }
      if (result.isTooLarge && slices < MAX_SLICES) {
        slices *= 2;
        slice = 0;
        continue;
      }
      failures += 1;
      if (failures > MAX_RETRIES) throw result.error;
      await this.sleep(Math.min(MAX_BACKOFF_MS, FIRST_BACKOFF_MS * 2 ** (failures - 1)));
    }
  }
}

/** A saved progress read back defensively: anything unreadable starts from nothing. */
const resumedProgressSchema = z
  .object({
    done: z.array(z.string()).catch([]),
    copied: z.record(z.string(), z.array(z.string())).catch({}),
  })
  .catch({ done: [], copied: {} });

function progressOf(value: unknown): Pick<EvalResultsFillProgress, "done" | "copied"> {
  return resumedProgressSchema.parse(value);
}
