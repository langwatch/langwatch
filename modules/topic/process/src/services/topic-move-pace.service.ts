import type { TopicClusteringClaimRepository } from "../repositories/topic-clustering-claim.repository.ts";
import { TOPIC_MOVE_RESULTS_PER_MINUTE } from "../rules/topic-move.rules.ts";

/** One key for the whole installation: whoever holds it is the only one sending. */
const SLOT_KEY = "topic-move:history-slot";
const RETRY_MS = 1_000;

type TopicMovePaceDeps = Readonly<{
  claims: Pick<TopicClusteringClaimRepository, "claim">;
  /** Waits, or returns early when the pass is aborted. */
  wait?: (input: { ms: number; signal?: AbortSignal | undefined }) => Promise<void>;
}>;

/**
 * The sending rate of the move's history, shared by every project on every worker. A page claims
 * the slot for as long as its results take at that rate, and the claim expires by itself. ADR-266.
 * @see modules/topic/specs/topic-move-to-evaluation.feature
 */
export class TopicMovePaceService {
  static create(deps: TopicMovePaceDeps): TopicMovePaceService {
    return new TopicMovePaceService(deps);
  }

  /** This worker's pages ask one at a time, in order, so no project is starved by the others. */
  #lastInLine: Promise<void> = Promise.resolve();

  private constructor(private readonly deps: TopicMovePaceDeps) {}

  /** Returns once this page may be sent, or once the pass is aborted. */
  async waitForSlot({
    results,
    signal,
  }: {
    results: number;
    signal?: AbortSignal | undefined;
  }): Promise<void> {
    if (results === 0) return;
    const turn = this.#lastInLine.then(() => this.claimSlot({ results, signal }));
    this.#lastInLine = turn.catch(() => undefined);
    await turn;
  }

  private async claimSlot({
    results,
    signal,
  }: {
    results: number;
    signal?: AbortSignal | undefined;
  }): Promise<void> {
    const ttlSeconds = Math.ceil((results * 60) / TOPIC_MOVE_RESULTS_PER_MINUTE);
    while (!signal?.aborted) {
      if (await this.deps.claims.claim({ key: SLOT_KEY, ttlSeconds })) return;
      await (this.deps.wait ?? pause)({ ms: RETRY_MS, signal });
    }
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
