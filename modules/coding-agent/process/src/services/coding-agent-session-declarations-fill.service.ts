import { setTimeout as wait } from "node:timers/promises";

import { createLogger } from "@langwatch/observability";

import type {
  CodingAgentSessionDeclarationsRepository,
  SessionDeclarationsTarget,
} from "../repositories/coding-agent-session-declarations.repository.ts";

/** Past this many slices of one partition a too-large copy fails like any other. */
const MAX_SLICES = 64;
const MAX_RETRIES = 5;
const FIRST_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;

const logger = createLogger("langwatch:coding-agent:session-declarations-fill");

/** What the step saves after each partition and returns at the end; a dry run fills `wouldCopy`. */
export type SessionDeclarationsFillProgress = Readonly<{
  /** The targets copied and marked filled. */
  done: readonly string[];
  /** Per unfinished target, the partitions already copied. */
  copied: Readonly<Record<string, readonly string[]>>;
  /** The targets that failed this run; the next run tries them again. */
  failed: readonly string[];
  wouldCopy: number;
}>;

/**
 * Fills `coding_agent_session_declarations` from the session events older than its view, one
 * source partition at a time, halving a partition into hash slices when it is too large, then
 * marks each ClickHouse target filled.
 * @see modules/coding-agent/specs/session-declarations.feature
 */
export class CodingAgentSessionDeclarationsFillService {
  private constructor(
    private readonly declarations: CodingAgentSessionDeclarationsRepository,
    private readonly sleep: (ms: number) => Promise<unknown>,
  ) {}

  static create({
    declarations,
    sleep = wait,
  }: {
    declarations: CodingAgentSessionDeclarationsRepository;
    sleep?: (ms: number) => Promise<unknown>;
  }): CodingAgentSessionDeclarationsFillService {
    return new CodingAgentSessionDeclarationsFillService(declarations, sleep);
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
    onProgress: (progress: SessionDeclarationsFillProgress) => Promise<void>;
  }): Promise<SessionDeclarationsFillProgress> {
    const resumed = progressOf(resumeFrom);
    const done = [...resumed.done];
    const copied = new Map(
      Object.entries(resumed.copied).map(([key, partitions]) => [key, [...partitions]]),
    );
    const failed: string[] = [];
    let wouldCopy = 0;
    const progress = () => ({ done, copied: Object.fromEntries(copied), failed, wouldCopy });
    for (const target of this.declarations.targets()) {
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
        logger.warn({ error, target: target.key }, "session declarations fill failed on a target");
        failed.push(target.key);
      }
    }
    if (failed.length > 0) {
      await onProgress(progress());
      throw new Error(`Session declarations fill failed on target(s): ${failed.join(", ")}`);
    }
    return progress();
  }

  /** How many of the target's partitions are not copied yet, for a dry run. */
  private async uncopied({
    target,
    copied,
  }: {
    target: SessionDeclarationsTarget;
    copied: readonly string[];
  }): Promise<number> {
    if (await this.declarations.isFilled({ target })) return 0;
    const partitions = await this.declarations.partitions({ target });
    return partitions.filter((partition) => !copied.includes(partition)).length;
  }

  /** Copies every partition not copied yet, then marks the target; stops early when aborted. */
  private async fillTarget({
    target,
    finished,
    signal,
    save,
  }: {
    target: SessionDeclarationsTarget;
    /** The partitions already copied; each one copied now is added. */
    finished: string[];
    signal: AbortSignal;
    save: () => Promise<void>;
  }): Promise<void> {
    if (await this.declarations.isFilled({ target })) return;
    for (const partition of await this.declarations.partitions({ target })) {
      if (signal.aborted) return;
      if (finished.includes(partition)) continue;
      await this.copyPartition({ target, partition });
      finished.push(partition);
      await save();
    }
    await this.declarations.markFilled({ target });
  }

  /**
   * Copies one partition, doubling its slices on a too-large copy and starting it over: a slice
   * copied again changes nothing. Any other error backs off and retries, then gives up.
   */
  private async copyPartition({
    target,
    partition,
  }: {
    target: SessionDeclarationsTarget;
    partition: string;
  }): Promise<void> {
    let slices = 1;
    let failures = 0;
    for (let slice = 0; slice < slices; ) {
      const result = await this.declarations.copy({ target, partition, slice, slices });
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
function progressOf(value: unknown): Pick<SessionDeclarationsFillProgress, "done" | "copied"> {
  const saved = typeof value === "object" && value !== null ? value : {};
  const done = Reflect.get(saved, "done");
  const copied = Reflect.get(saved, "copied");
  return {
    done: stringsOf(done),
    copied:
      typeof copied === "object" && copied !== null && !Array.isArray(copied)
        ? Object.fromEntries(
            Object.entries(copied).map(([key, partitions]) => [key, stringsOf(partitions)]),
          )
        : {},
  };
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((each) => typeof each === "string") : [];
}
