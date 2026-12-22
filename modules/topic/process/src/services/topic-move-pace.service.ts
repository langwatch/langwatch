import { TOPIC_MOVE_RESULTS_PER_MINUTE } from "../rules/topic-move.rules.ts";

type TopicMovePaceDeps = Readonly<{
  now: () => number;
  /** Waits, or returns early when the pass is aborted. */
  wait?: (input: { ms: number; signal?: AbortSignal | undefined }) => Promise<void>;
}>;

/**
 * One worker's sending rate for the move's history, shared by every project it moves at once.
 * Each page takes the next free slot and pushes the one after it back by its own size. ADR-266.
 * @see modules/topic/specs/topic-move-to-evaluation.feature
 */
export class TopicMovePaceService {
  static create(deps: TopicMovePaceDeps): TopicMovePaceService {
    return new TopicMovePaceService(deps);
  }

  #nextFreeAtMs = 0;

  private constructor(private readonly deps: TopicMovePaceDeps) {}

  /** Waits for this page's slot. Reserved before waiting, so two projects never share one. */
  async waitForSlot({
    results,
    signal,
  }: {
    results: number;
    signal?: AbortSignal | undefined;
  }): Promise<void> {
    if (results === 0) return;
    const nowMs = this.deps.now();
    const startsAtMs = Math.max(nowMs, this.#nextFreeAtMs);
    this.#nextFreeAtMs = startsAtMs + (results * 60_000) / TOPIC_MOVE_RESULTS_PER_MINUTE;
    if (startsAtMs > nowMs) await (this.deps.wait ?? pause)({ ms: startsAtMs - nowMs, signal });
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
