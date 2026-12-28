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
   * The next frames in order, once there are any. A frame missing for a second is read from the
   * run's progress, and passed over when that no longer keeps it, so it never holds the run open.
   */
  async nextFrames(): Promise<EvaluationV3Event[]> {
    if (this.#ready.length === 0) await this.#untilAccepted();
    if (this.#isGapOver()) await this.#fillGap();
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

  /** Waits for the next message, or until a missing frame's wait is up. */
  async #untilAccepted(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await new Promise<void>((resolve) => {
      this.#wake = resolve;
      if (this.#gapEndsAt === undefined) return;
      timer = setTimeout(resolve, Math.max(0, this.#gapEndsAt - nowInstant().epochMilliseconds));
    });
    clearTimeout(timer);
    this.#wake = undefined;
  }

  async #fillGap(): Promise<void> {
    try {
      for (const recent of await this.#deps.findRecentFrames()) this.accept(recent);
    } catch (error) {
      logger.warn({ error }, "Could not read a run's missing frames from its progress");
    }
    if (this.#early.size === 0) return;

    logger.warn({ afterSeq: this.#lastSeq }, "A run's stream goes on without a frame it missed");
    const held = [...this.#early].toSorted(([left], [right]) => left - right);
    for (const [seq, frame] of held) this.#release({ seq, frame });
    this.#gapEndsAt = undefined;
  }
}
