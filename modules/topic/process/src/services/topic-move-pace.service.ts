import type { TopicClusteringClaimRepository } from "../repositories/topic-clustering-claim.repository.ts";
import {
  TOPIC_MOVE_HISTORY_MS_PER_PASS,
  TOPIC_MOVE_RESULTS_PER_MINUTE,
} from "../rules/topic-move.rules.ts";

/** One key for the whole installation: whoever holds it is the only one sending. */
const SLOT_KEY = "topic-move:history-slot";
const RETRY_MS = 1_000;

type TopicMovePaceDeps = Readonly<{
  claims: Pick<TopicClusteringClaimRepository, "claim">;
  /** Waits, or returns early when the pass is aborted. */
  wait?: (input: { ms: number; signal?: AbortSignal | undefined }) => Promise<void>;
  /** A monotonic clock in milliseconds, for the time one pass may send. */
  now?: () => number;
}>;

/**
 * The sending rate of the move's history, shared by every project on every worker. A page claims
 * the slot for as long as its results take at that rate, and the claim expires by itself. A pass
 * sends for `TOPIC_MOVE_HISTORY_MS_PER_PASS`, then leaves the rest to the next one. ADR-266.
 * @see modules/topic/specs/topic-move-to-evaluation.feature
 */
export class TopicMovePaceService {
  static create(deps: TopicMovePaceDeps): TopicMovePaceService {
    return new TopicMovePaceService(deps);
  }

  /** This worker's pages ask one at a time, in order, so no project is starved by the others. */
  #lastInLine: Promise<void> = Promise.resolve();
  #passEndsAt = Number.POSITIVE_INFINITY;

  private constructor(private readonly deps: TopicMovePaceDeps) {}

  /** Gives a new pass its sending time. */
  startPass(): void {
    this.#passEndsAt = this.now() + TOPIC_MOVE_HISTORY_MS_PER_PASS;
  }

  /** Whether this pass used up its sending time. */
  isPassSpent(): boolean {
    return this.now() >= this.#passEndsAt;
  }

  /** True once this page may be sent; false once the pass is aborted or out of time. */
  async waitForSlot({
    results,
    signal,
  }: {
    results: number;
    signal?: AbortSignal | undefined;
  }): Promise<boolean> {
    if (results === 0) return true;
    const turn = this.#lastInLine.then(() => this.claimSlot({ results, signal }));
    this.#lastInLine = turn.then(
      () => undefined,
      () => undefined,
    );
    return turn;
  }

  private async claimSlot({
    results,
    signal,
  }: {
    results: number;
    signal?: AbortSignal | undefined;
  }): Promise<boolean> {
    const ttlSeconds = Math.ceil((results * 60) / TOPIC_MOVE_RESULTS_PER_MINUTE);
    while (!signal?.aborted && !this.isPassSpent()) {
      if (await this.deps.claims.claim({ key: SLOT_KEY, ttlSeconds })) return !signal?.aborted;
      await (this.deps.wait ?? pause)({ ms: RETRY_MS, signal });
    }
    return false;
  }

  private now(): number {
    return (this.deps.now ?? performance.now.bind(performance))();
  }
}

function pause({ ms, signal }: { ms: number; signal?: AbortSignal | undefined }): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
    if (signal?.aborted) done();
  });
}
