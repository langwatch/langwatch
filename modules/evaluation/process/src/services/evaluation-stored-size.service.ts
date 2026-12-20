import { setTimeout as wait } from "node:timers/promises";

import type {
  ClickHouseTarget,
  EvaluationStoredSizeRepository,
  SizeMaterialisation,
} from "../repositories/evaluation-stored-size.repository.ts";

const POLL_INTERVAL_MS = 30_000;
const FIRST_POLL_MS = 1_000;
const SHARED_TARGET = "shared";

/** What the step saves after each target and returns at the end; dry runs list `wouldStart`. */
export type StoredSizeProgress = Readonly<{
  done: readonly string[];
  wouldStart: readonly string[];
}>;

/**
 * Stores `_size_bytes` in evaluation_runs parts written before goose 00032, one materialisation
 * per ClickHouse target, so the storage meter reads a stored number instead of recomputing it
 * from Inputs and Details. Spec: modules/evaluation/specs/evaluation-stored-size.feature.
 */
export class EvaluationStoredSizeService {
  private constructor(
    private readonly sizes: EvaluationStoredSizeRepository,
    private readonly pollIntervalMs: number,
  ) {}

  static create({
    sizes,
    pollIntervalMs = POLL_INTERVAL_MS,
  }: {
    sizes: EvaluationStoredSizeRepository;
    pollIntervalMs?: number;
  }): EvaluationStoredSizeService {
    return new EvaluationStoredSizeService(sizes, pollIntervalMs);
  }

  /**
   * Every target is read again on each run, never skipped from a checkpoint, so a target rebound
   * to another server is checked where it now lives. One target failing does not stop the rest;
   * the run fails after them, naming each.
   */
  async storeEvaluationRunSizes({
    dryRun,
    signal,
    onTargetDone,
  }: {
    dryRun: boolean;
    signal: AbortSignal;
    onTargetDone: (progress: StoredSizeProgress) => Promise<void>;
  }): Promise<StoredSizeProgress> {
    const done: string[] = [];
    const wouldStart: string[] = [];
    const failures: string[] = [];
    for (const target of this.sizes.targets()) {
      const name = target.organizationId ?? SHARED_TARGET;
      if (signal.aborted) break;
      let finished: "done" | "aborted" | "dry-run";
      try {
        finished = await this.storeOnTarget({ target, dryRun, signal, wouldStart, name });
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
        continue;
      }
      if (finished === "aborted") break;
      if (finished === "dry-run") continue;
      done.push(name);
      await onTargetDone({ done, wouldStart });
    }
    if (failures.length > 0) throw new Error(failures.join(" "));
    return { done, wouldStart };
  }

  private async storeOnTarget({
    target,
    name,
    dryRun,
    signal,
    wouldStart,
  }: {
    target: ClickHouseTarget;
    name: string;
    dryRun: boolean;
    signal: AbortSignal;
    wouldStart: string[];
  }): Promise<"done" | "aborted" | "dry-run"> {
    const [latest] = await this.sizes.findSizeMaterialisations(target);
    const running = latest !== undefined && !latest.isDone;
    if (running && latest.latestFailReason) throw failedMaterialisation({ name, mutation: latest });
    if (!running && (await this.sizes.countPartsWithoutStoredSizes(target)) === 0) {
      return dryRun ? "dry-run" : "done";
    }
    if (dryRun) {
      if (!running) wouldStart.push(name);
      return "dry-run";
    }
    if (!running) await this.sizes.startSizeMaterialisation(target);
    if (!(await this.finished({ target, name, signal }))) return "aborted";
    // A finished, killed or pruned mutation proves nothing alone: the parts decide.
    const left = await this.sizes.countPartsWithoutStoredSizes(target);
    if (left > 0) throw partsStillUnstored({ name, parts: left });
    return "done";
  }

  /** Polls the newest materialisation until it is done, from a second doubling to the interval. */
  private async finished({
    target,
    name,
    signal,
  }: {
    target: ClickHouseTarget;
    name: string;
    signal: AbortSignal;
  }): Promise<boolean> {
    let delayMs = Math.min(FIRST_POLL_MS, this.pollIntervalMs);
    while (!signal.aborted) {
      const [latest] = await this.sizes.findSizeMaterialisations(target);
      if (latest === undefined || latest.isDone) return true;
      if (latest.latestFailReason) throw failedMaterialisation({ name, mutation: latest });
      await wait(delayMs, undefined, { signal }).catch(() => undefined);
      delayMs = Math.min(delayMs * 2, this.pollIntervalMs);
    }
    return false;
  }
}

function partsStillUnstored({ name, parts }: { name: string; parts: number }): Error {
  return new Error(
    `On the ${name} target, ${parts} evaluation_runs parts still do not store their size after ` +
      "the materialisation ended (it may have been killed). Retry this step to start another.",
  );
}

function failedMaterialisation({
  name,
  mutation,
}: {
  name: string;
  mutation: SizeMaterialisation;
}): Error {
  return new Error(
    `ClickHouse could not store evaluation run sizes on the ${name} target ` +
      `(mutation ${mutation.mutationId}, ${mutation.partsToDo} parts left): ` +
      `${mutation.latestFailReason}. Fix the cause on the ClickHouse server, then retry this step.`,
  );
}
