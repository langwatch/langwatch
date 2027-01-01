import { setTimeout as wait } from "node:timers/promises";

import { createLogger, type Logger } from "@langwatch/observability";

import type {
  ClickHouseTarget,
  KeepForeverRewrite,
  RetroactiveRetentionRepository,
} from "../repositories/retroactive-retention.repository.ts";

const POLL_INTERVAL_MS = 30_000;
const FIRST_POLL_MS = 1_000;
const SHARED_TARGET = "shared";

/** What the step saves after each target and returns at the end; dry runs list `wouldStart`. */
export type KeepForeverProgress = Readonly<{
  done: readonly string[];
  wouldStart: readonly string[];
}>;

/**
 * Re-stamps the event log rows written before only customer telemetry expired (Alex,
 * 2026-10-09), one rewrite per ClickHouse target through eventing's retention operation.
 * Spec: modules/data-retention/specs/event-log-retention-via-eventing.feature.
 */
export class EventLogKeepForeverService {
  /** Each cancelled part already warned of, by target, mutation and text. */
  readonly #warned = new Set<string>();

  private constructor(
    private readonly retroactive: RetroactiveRetentionRepository,
    private readonly pollIntervalMs: number,
    private readonly logger: Pick<Logger, "warn">,
  ) {}

  static create({
    retroactive,
    pollIntervalMs = POLL_INTERVAL_MS,
    logger = createLogger("langwatch:data-retention:event-log-keep-forever"),
  }: {
    retroactive: RetroactiveRetentionRepository;
    pollIntervalMs?: number;
    logger?: Pick<Logger, "warn">;
  }): EventLogKeepForeverService {
    return new EventLogKeepForeverService(retroactive, pollIntervalMs, logger);
  }

  async keepIndefiniteEventsForever({
    dryRun,
    signal,
    done: alreadyDone,
    onTargetDone,
  }: {
    dryRun: boolean;
    signal: AbortSignal;
    done: readonly string[];
    onTargetDone: (progress: KeepForeverProgress) => Promise<void>;
  }): Promise<KeepForeverProgress> {
    const done = [...alreadyDone];
    const wouldStart: string[] = [];
    for (const target of this.retroactive.keepForeverTargets()) {
      const name = target.organizationId ?? SHARED_TARGET;
      if (done.includes(name)) continue;
      if (signal.aborted) break;
      const keepGoing = await this.rewriteTarget({
        target,
        name,
        dryRun,
        signal,
        done,
        wouldStart,
        onTargetDone,
      });
      if (!keepGoing) break;
    }
    return { done, wouldStart };
  }

  /** Brings one target to a finished rewrite, recording it in `done`; false when aborted. */
  private async rewriteTarget({
    target,
    name,
    dryRun,
    signal,
    done,
    wouldStart,
    onTargetDone,
  }: {
    target: ClickHouseTarget;
    name: string;
    dryRun: boolean;
    signal: AbortSignal;
    done: string[];
    wouldStart: string[];
    onTargetDone: (progress: KeepForeverProgress) => Promise<void>;
  }): Promise<boolean> {
    const [latest] = await this.retroactive.findKeepForeverRewrites(target);
    const running = latest !== undefined && !latest.isDone;
    // A finished, unfailed rewrite already holds the target: nothing to start or wait for.
    if (latest?.isDone && !latest.latestFailReason) {
      done.push(name);
      if (!dryRun) await onTargetDone({ done, wouldStart });
      return true;
    }
    if (dryRun) {
      if (!running) wouldStart.push(name);
      return true;
    }
    if (!running) await this.retroactive.startKeepForeverRewrite(target);
    if (!(await this.finished({ target, signal }))) return false;
    done.push(name);
    await onTargetDone({ done, wouldStart });
    return true;
  }

  /**
   * Polls the target's newest rewrite until it is done; false when aborted first. The wait
   * starts at a second and doubles to the poll interval, so a small store is not held 30 s.
   */
  private async finished({
    target,
    signal,
  }: {
    target: ClickHouseTarget;
    signal: AbortSignal;
  }): Promise<boolean> {
    let delayMs = Math.min(FIRST_POLL_MS, this.pollIntervalMs);
    while (!signal.aborted) {
      const [latest] = await this.retroactive.findKeepForeverRewrites(target);
      if (latest === undefined || latest.isDone) return true;
      if (latest.latestFailReason) throw failedRewrite({ target, rewrite: latest });
      this.warnOfCancelledPart({ target, rewrite: latest });
      await wait(delayMs, undefined, { signal }).catch(() => undefined);
      delayMs = Math.min(delayMs * 2, this.pollIntervalMs);
    }
    return false;
  }

  /** Says once per mutation and text what keeps the wait from ending. */
  private warnOfCancelledPart({
    target,
    rewrite,
  }: {
    target: ClickHouseTarget;
    rewrite: KeepForeverRewrite;
  }): void {
    const { mutationId, partsToDo, cancelledPartReason } = rewrite;
    const name = target.organizationId ?? SHARED_TARGET;
    const warning = `${name} ${mutationId} ${cancelledPartReason}`;
    if (!cancelledPartReason || this.#warned.has(warning)) return;
    this.#warned.add(warning);
    this.logger.warn(
      { target: name, mutationId, partsToDo, reason: cancelledPartReason },
      "ClickHouse cancelled a part of the event log's re-stamp " +
        "and waits to run it again: check that merges are not stopped on the table",
    );
  }
}

function failedRewrite({
  target,
  rewrite,
}: {
  target: ClickHouseTarget;
  rewrite: KeepForeverRewrite;
}): Error {
  return new Error(
    `ClickHouse could not re-stamp the event log's never-expiring rows on the ` +
      `${target.organizationId ?? SHARED_TARGET} target (mutation ${rewrite.mutationId}, ` +
      `${rewrite.partsToDo} parts left): ${rewrite.latestFailReason}. ` +
      "Fix the cause on the ClickHouse server, then retry this step.",
  );
}
