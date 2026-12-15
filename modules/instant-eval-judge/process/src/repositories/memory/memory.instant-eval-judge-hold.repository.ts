/**
 * The judge calls' holds in this process: the Redis store's contract over a map, for a suite and
 * for a process that opens no Redis.
 */

import { type Instant, nowInstant } from "@langwatch/time";

import {
  type InstantEvalJudgeHoldOutcome,
  type InstantEvalJudgeHoldRepository,
  type InstantEvalJudgePosted,
  InstantEvalJudgePostedTotalLostError,
} from "../instant-eval-judge-hold.repository.ts";

type Held = { readonly nanoUsd: number; readonly expiresAt: number };
/** A total recreated by a post after a loss carries no epoch until the next reading mints one. */
type Posted = { readonly nanoUsd: number; readonly epoch: string | undefined };

export class MemoryInstantEvalJudgeHoldRepository implements InstantEvalJudgeHoldRepository {
  readonly #held = new Map<string, Map<string, Held>>();
  readonly #posted = new Map<string, Posted>();
  #epochs = 0;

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
    postedSince,
    isHeldOnly = false,
  }: {
    organizationId: string;
    holdId: string;
    nanoUsd: number;
    limitNanoUsd: number;
    ttlMs: number;
    postedSince?: InstantEvalJudgePosted | undefined;
    isHeldOnly?: boolean | undefined;
  }): Promise<InstantEvalJudgeHoldOutcome> {
    const live = this.#live(organizationId);
    if (isHeldOnly && !live.has(holdId)) return { isReserved: false, heldNanoUsd: 0 };
    const posted = this.#posted.get(organizationId);
    const sincePosted =
      postedSince === undefined ? 0 : (posted?.nanoUsd ?? 0) - postedSince.nanoUsd;
    if (postedSince !== undefined && (posted?.epoch !== postedSince.epoch || sincePosted < 0)) {
      throw new InstantEvalJudgePostedTotalLostError();
    }
    const heldNanoUsd = this.#sum({ live, except: holdId }) + sincePosted;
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

  async getPosted({ organizationId }: { organizationId: string }): Promise<InstantEvalJudgePosted> {
    const posted = this.#posted.get(organizationId);
    const read = {
      nanoUsd: posted?.nanoUsd ?? 0,
      epoch: posted?.epoch ?? `epoch_${++this.#epochs}`,
    };
    this.#posted.set(organizationId, read);
    return read;
  }

  async post({
    organizationId,
    nanoUsd,
    holdId,
  }: {
    organizationId: string;
    nanoUsd: number;
    holdId?: string | undefined;
  }): Promise<void> {
    const posted = this.#posted.get(organizationId);
    this.#posted.set(organizationId, {
      nanoUsd: (posted?.nanoUsd ?? 0) + nanoUsd,
      epoch: posted?.epoch,
    });
    if (holdId !== undefined) this.#held.get(organizationId)?.delete(holdId);
  }

  /** What the organization's live holds come to; for a suite to look at. */
  async heldNanoUsd({ organizationId }: { organizationId: string }): Promise<number> {
    return this.#sum({ live: this.#live(organizationId) });
  }

  /** Drops the organization's posted total, as a Redis that lost it would; for a suite to drive. */
  losePosted({ organizationId }: { organizationId: string }): void {
    this.#posted.delete(organizationId);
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
