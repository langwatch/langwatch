import type { TopicClusteringClaimRepository } from "../repositories/topic-clustering-claim.repository.ts";
import {
  TOPIC_MOVE_HISTORY_MS_PER_PASS,
  TOPIC_MOVE_HISTORY_ROUND_SECONDS,
  TOPIC_MOVE_RESULTS_PER_MINUTE,
} from "../rules/topic-move.rules.ts";

/** One key for the whole installation: whoever holds it is the only one sending. */
const SLOT_KEY = "topic-move:history-slot";
/** Held for an hour by the pass that sends history, so the passes in between send none. */
const ROUND_KEY = "topic-move:history-round";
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
 * the slot for as long as its results take at that rate, and the claim expires by itself. One pass
 * an hour sends, for `TOPIC_MOVE_HISTORY_MS_PER_PASS`, and leaves the rest to the next. ADR-266.
 * @see modules/topic/specs/topic-move-to-evaluation.feature
 */
export class TopicMovePaceService {
  static create(deps: TopicMovePaceDeps): TopicMovePaceService {
    return new TopicMovePaceService(deps);
  }

  /** This worker's pages ask one at a time, in order, so no project is starved by the others. */
  #lastInLine: Promise<void> = Promise.resolve();
  /** When this pass stops sending; unset until a project of the pass first asks. */
  #passEndsAt: Promise<number> | undefined;

  private constructor(private readonly deps: TopicMovePaceDeps) {}

  /** Lets a new pass ask for its sending time. */
  startPass(): void {
    this.#passEndsAt = undefined;
  }

  /** Whether this pass has no sending time left, or none because another pass had this hour's. */
  async isPassSpent(): Promise<boolean> {
    this.#passEndsAt ??= this.openRound();
    const endsAt = await this.#passEndsAt;
    return this.now() >= endsAt;
  }

  /** Takes this hour's round for the pass and answers when its sending time ends. */
  private async openRound(): Promise<number> {
    const claim = { key: ROUND_KEY, ttlSeconds: TOPIC_MOVE_HISTORY_ROUND_SECONDS };
    try {
      const isOpened = await this.deps.claims.claim(claim);
      return isOpened ? this.now() + TOPIC_MOVE_HISTORY_MS_PER_PASS : Number.NEGATIVE_INFINITY;
    } catch (error) {
      this.#passEndsAt = undefined;
      throw error;
    }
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
    while (!signal?.aborted && !(await this.isPassSpent())) {
      if (await this.deps.claims.claim({ key: SLOT_KEY, ttlSeconds })) {
        return !signal?.aborted && !(await this.isPassSpent());
      }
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
