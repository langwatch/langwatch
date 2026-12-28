/**
 * One streamed run's frames put back in the order the fold numbered them: the worker publishes
 * each event's frames in a job of its own, so a later frame can arrive first.
 * Design: modules/experiment/specs/experiment-run-execution.md section 7.
 */
import type { EvaluationV3Event } from "@langwatch/experiment-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type { ExperimentRunStreamMessage } from "../../../repositories/experiment-run-event-stream.repository.ts";

const logger = createLogger("langwatch:experiments-v3:frame-sequence");

/** How long a frame is held for the one before it, before the run's progress is read for it. */
const FRAME_GAP_WAIT_MS = 1_000;
/** How long the stream is quiet before the progress is read, in case its last frame was lost. */
const QUIET_WAIT_MS = 5_000;
/** How long one read of the progress may take, so a store that does not answer holds nothing. */
const PROGRESS_READ_LIMIT_MS = 1_000;

type FrameSequenceDeps = {
  /** The run's recent frames, for one that never arrived. */
  findRecentFrames: () => Promise<readonly ExperimentRunStreamMessage[]>;
};

export class ExperimentRunFrameSequenceService {
  readonly #deps: FrameSequenceDeps;
  /** Frames held back for one before them that has not arrived. */
  readonly #early = new Map<number, EvaluationV3Event>();
  #ready: EvaluationV3Event[] = [];
  #lastSeq = 0;
  #gapEndsAt: number | undefined;
  #wake: (() => void) | undefined;

  private constructor(deps: FrameSequenceDeps) {
    this.#deps = deps;
  }

  static create(deps: FrameSequenceDeps): ExperimentRunFrameSequenceService {
    return new ExperimentRunFrameSequenceService(deps);
  }

  /** Takes one frame in; a redelivered one changes nothing. */
  accept({ seq, frame }: ExperimentRunStreamMessage): void {
    // Never folded, so it repeats the last seq; only folded frames are put in order.
    if (frame.type === "cell_started") this.#ready.push(frame);
    else if (seq > this.#lastSeq) this.#early.set(seq, frame);
    this.#releaseNext();
    this.#wake?.();
  }

  /**
   * The next frames in order, or none after a quiet wait. A missing frame is read from the run's
   * progress, the last one too, and passed over when that no longer keeps it.
   */
  async nextFrames(): Promise<EvaluationV3Event[]> {
    const wasQuiet = this.#ready.length === 0 && !(await this.#isAcceptedInTime());
    if (wasQuiet || this.#isGapOver()) {
      await this.#readProgress();
      // The read takes time: a frame that arrived meanwhile may have ended this gap for another.
      if (this.#isGapOver()) this.#passOverGap();
    }
    const frames = this.#ready;
    this.#ready = [];
    return frames;
  }

  /** Releases the frames that follow the last one, and starts the wait for a missing one. */
  #releaseNext(): void {
    const releasedBefore = this.#lastSeq;
    let next = this.#early.get(this.#lastSeq + 1);
    while (next !== undefined) {
      this.#release({ seq: this.#lastSeq + 1, frame: next });
      next = this.#early.get(this.#lastSeq + 1);
    }
    if (this.#early.size === 0) this.#gapEndsAt = undefined;
    else if (this.#gapEndsAt === undefined || this.#lastSeq > releasedBefore) {
      this.#gapEndsAt = nowInstant().epochMilliseconds + FRAME_GAP_WAIT_MS;
    }
  }

  #release({ seq, frame }: ExperimentRunStreamMessage): void {
    this.#early.delete(seq);
    this.#lastSeq = seq;
    this.#ready.push(frame);
  }

  #isGapOver(): boolean {
    return this.#gapEndsAt !== undefined && nowInstant().epochMilliseconds >= this.#gapEndsAt;
  }

  /** Waits for the next message; false when a missing frame's wait or the quiet one ends first. */
  async #isAcceptedInTime(): Promise<boolean> {
    const now = nowInstant().epochMilliseconds;
    const waitMs = Math.min(QUIET_WAIT_MS, Math.max(0, (this.#gapEndsAt ?? Infinity) - now));
    const accepted = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), waitMs);
      this.#wake = () => {
        clearTimeout(timer);
        resolve(true);
      };
    });
    this.#wake = undefined;
    return accepted;
  }

  /** Takes in the frames the run's progress keeps, within the read's limit. */
  async #readProgress(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error("The run's progress was not read in time")),
        PROGRESS_READ_LIMIT_MS,
      );
    });
    try {
      const recentFrames = await Promise.race([this.#deps.findRecentFrames(), limit]);
      for (const recent of recentFrames) this.accept(recent);
    } catch (error) {
      logger.warn({ error }, "Could not read a run's missing frames from its progress");
    } finally {
      clearTimeout(timer);
    }
  }

  /** Goes on from the first frame held; a later gap among the held ones gets a wait of its own. */
  #passOverGap(): void {
    logger.warn({ afterSeq: this.#lastSeq }, "A run's stream goes on without a frame it missed");
    this.#lastSeq = Math.min(...this.#early.keys()) - 1;
    this.#releaseNext();
  }
}
