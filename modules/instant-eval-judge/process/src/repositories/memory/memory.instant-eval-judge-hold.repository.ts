/**
 * The judge calls' holds in this process: the Redis store's contract over a map, for a suite and
 * for a process that opens no Redis.
 */

import { type Instant, nowInstant } from "@langwatch/time";

import type {
  InstantEvalJudgeHoldOutcome,
  InstantEvalJudgeHoldRepository,
} from "../instant-eval-judge-hold.repository.ts";

type Held = { readonly nanoUsd: number; readonly expiresAt: number };

export class MemoryInstantEvalJudgeHoldRepository implements InstantEvalJudgeHoldRepository {
  readonly #held = new Map<string, Map<string, Held>>();

  private constructor(private readonly now: () => Instant) {}

  /** `now` is injected so a suite can drive a lapse without sleeping. */
  static create({
    now = nowInstant,
  }: { now?: () => Instant } = {}): MemoryInstantEvalJudgeHoldRepository {
    return new MemoryInstantEvalJudgeHoldRepository(now);
  }

  async reserve({
    organizationId,
    holdId,
    nanoUsd,
    limitNanoUsd,
    ttlMs,
  }: {
    organizationId: string;
    holdId: string;
    nanoUsd: number;
    limitNanoUsd: number;
    ttlMs: number;
  }): Promise<InstantEvalJudgeHoldOutcome> {
    const live = this.#live(organizationId);
    const heldNanoUsd = this.#sum({ live, except: holdId });
    if (heldNanoUsd + nanoUsd > limitNanoUsd) return { isReserved: false, heldNanoUsd };
    live.set(holdId, { nanoUsd, expiresAt: this.now().epochMilliseconds + ttlMs });
    return { isReserved: true, heldNanoUsd };
  }

  async release({
    organizationId,
    holdId,
  }: {
    organizationId: string;
    holdId: string;
  }): Promise<void> {
    this.#held.get(organizationId)?.delete(holdId);
  }

  /** What the organization's live holds come to; for a suite to look at. */
  async heldNanoUsd({ organizationId }: { organizationId: string }): Promise<number> {
    return this.#sum({ live: this.#live(organizationId) });
  }

  #live(organizationId: string): Map<string, Held> {
    let live = this.#held.get(organizationId);
    if (!live) {
      live = new Map();
      this.#held.set(organizationId, live);
    }
    const now = this.now().epochMilliseconds;
    for (const [id, hold] of live) if (hold.expiresAt <= now) live.delete(id);
    return live;
  }

  #sum({ live, except }: { live: ReadonlyMap<string, Held>; except?: string }): number {
    let total = 0;
    for (const [id, hold] of live) if (id !== except) total += hold.nanoUsd;
    return total;
  }
}
