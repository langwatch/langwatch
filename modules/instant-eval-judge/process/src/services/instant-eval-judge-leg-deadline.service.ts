/**
 * A routed leg's provider timeout, kept apart from the caller's stop.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import { nowInstant } from "@langwatch/time";

import type { InstantEvalRateLimiter } from "../channels/instant-eval-classifier.channel.ts";

/**
 * A leg's provider timeout, apart from the caller's stop. Its clock runs only while the leg is
 * with the provider: waiting on a rate limiter pauses it, so queueing never times a leg out. A
 * `limitMs`, a guardrail's, counts that wait too.
 */
export class InstantEvalJudgeLegDeadlineService {
  private readonly controller = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private startedAtMs = 0;
  private isStopped = false;

  private constructor(
    private remainingMs: number,
    private readonly limit: AbortSignal | undefined,
    private readonly limitAtMs: number,
  ) {}

  /** Starts the clock at once: a leg's deadline exists only while the leg runs. */
  static create({
    timeoutMs,
    limitMs,
  }: {
    timeoutMs: number;
    limitMs?: number | undefined;
  }): InstantEvalJudgeLegDeadlineService {
    const limit = limitMs === undefined ? undefined : AbortSignal.timeout(limitMs);
    const limitAtMs = nowInstant().epochMilliseconds + (limitMs ?? Infinity);
    const deadline = new InstantEvalJudgeLegDeadlineService(timeoutMs, limit, limitAtMs);
    deadline.resume();
    return deadline;
  }

  /** Whether the leg's own clock ran out, whatever the channel threw for it. */
  get isTimedOut(): boolean {
    return this.controller.signal.aborted || this.limit?.aborted === true;
  }

  /** What the leg may still take before its timeout or its limit ends it. */
  get leftMs(): number {
    const now = nowInstant().epochMilliseconds;
    const runMs = this.timer === undefined ? 0 : now - this.startedAtMs;
    return Math.min(this.remainingMs - runMs, this.limitAtMs - now);
  }

  /** What the channel is handed: the leg's timeout, and the caller's stop when there is one. */
  signalWith(caller: AbortSignal | undefined): AbortSignal {
    return anyOf([this.controller.signal, this.limit, caller]);
  }

  pausing({
    limiter,
    signal,
  }: {
    limiter: InstantEvalRateLimiter;
    signal: AbortSignal | undefined;
  }): InstantEvalRateLimiter {
    return {
      acquire: async (permit) => {
        this.pause();
        try {
          await limiter.acquire(permit, this.limit ? anyOf([this.limit, signal]) : signal);
        } finally {
          this.resume();
        }
      },
    };
  }

  stop(): void {
    this.isStopped = true;
    this.clear();
  }

  private clear(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private pause(): void {
    if (this.timer === undefined) return;
    this.clear();
    this.remainingMs -= nowInstant().epochMilliseconds - this.startedAtMs;
  }

  private resume(): void {
    if (this.isStopped || this.controller.signal.aborted || this.timer !== undefined) return;
    this.startedAtMs = nowInstant().epochMilliseconds;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        this.controller.abort(new DOMException("The routed leg timed out", "TimeoutError"));
      },
      Math.max(0, this.remainingMs),
    );
  }
}

function anyOf(signals: readonly (AbortSignal | undefined)[]): AbortSignal {
  return AbortSignal.any(signals.filter((signal) => signal !== undefined));
}
