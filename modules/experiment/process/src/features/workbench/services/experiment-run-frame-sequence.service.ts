/**
 * One streamed run's frames put back in the order the fold numbered them: the worker publishes
 * each event's frames in a job of its own, so a later frame can arrive first.
 * Design: modules/experiment/specs/experiment-run-execution.md section 7.
 */
import type { EvaluationV3Event } from "@langwatch/experiment-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type { ExperimentRunStreamMessage } from "../../../repositories/experiment-run-event-stream.repository.ts";
import type { ExperimentRunProgressState } from "../../../repositories/experiment-run-fold.repository.ts";
import {
  endsRun,
  findRunResultKeys,
  storedResultsOf,
} from "../../../rules/experiment-run-frames.rules.ts";

const logger = createLogger("langwatch:experiments-v3:frame-sequence");

/** How long a frame is held for the one before it, before the run's progress is read for it. */
const FRAME_GAP_WAIT_MS = 1_000;
/** How long the stream is quiet before the progress is read, in case its last frame was lost. */
const QUIET_WAIT_MS = 5_000;
/** How long one read of the progress may take, so a store that does not answer holds nothing. */
const PROGRESS_READ_LIMIT_MS = 1_000;

type FrameSequenceDeps = {
  /** The run's progress, for a frame that never arrived; none before the fold holds the run. */
  findProgress: () => Promise<ExperimentRunProgressState | undefined>;
};

export class ExperimentRunFrameSequenceService {
  readonly #deps: FrameSequenceDeps;
  /** Frames held back for one before them that has not arrived. */
  readonly #early = new Map<number, EvaluationV3Event>();
  /** Frames the stream went on without, sent after all when they arrive. */
  readonly #passedOver = new Set<number>();
  /** The results already sent, by their key. */
  readonly #sentResults = new Set<string>();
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

  /** A stream opened again: what the run's progress keeps comes first, then the frames after it. */
  static resume({
    progress,
    ...deps
  }: FrameSequenceDeps & {
    progress: ExperimentRunProgressState;
  }): ExperimentRunFrameSequenceService {
    const sequence = new ExperimentRunFrameSequenceService(deps);
    sequence.#lastSeq = progress.seq;
    const end = progress.recentEvents.findLast((recent) => endsRun(recent.frame));
    sequence.#ready = [
      ...storedResultsOf(progress).values(),
      { type: "progress", completed: progress.progress, total: progress.total },
      ...(end ? [end.frame] : []),
    ];
    return sequence;
  }

  /** Takes one frame in; a redelivered one changes nothing. */
  accept({ seq, frame }: ExperimentRunStreamMessage): void {
    // Never folded, so it repeats the last seq; only folded frames are put in order.
    if (frame.type === "cell_started") this.#ready.push(frame);
    else if (seq > this.#lastSeq) this.#early.set(seq, frame);
    else if (this.#passedOver.delete(seq) && findRunResultKeys(frame).length > 0) {
      this.#ready.push(frame);
    }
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
    const end = frames.findIndex(endsRun);
    if (end === -1) {
      for (const frame of frames) this.#noteSent(frame);
      return frames;
    }
    // The run is over, so a result still missing arrives with its last frame or not at all.
    const stored = await this.#storedResults();
    // Nothing is read after the last frame, so what arrived behind it goes before it.
    const late = [...frames.slice(end + 1), ...this.#ready, ...stored];
    const before = frames.slice(0, end);
    for (const frame of before) this.#noteSent(frame);
    for (const frame of late) {
      const [key] = findRunResultKeys(frame);
      if (key === undefined || this.#sentResults.has(key)) continue;
      this.#noteSent(frame);
      before.push(frame);
    }
    return [...before, frames[end]!];
  }

  #noteSent(frame: EvaluationV3Event): void {
    for (const key of findRunResultKeys(frame)) this.#sentResults.add(key);
  }

  /** The results the run's progress keeps. */
  async #storedResults(): Promise<EvaluationV3Event[]> {
    const progress = await this.#findProgressInTime();
    return progress ? [...storedResultsOf(progress).values()] : [];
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

  /** Takes in the frames the run's progress keeps. */
  async #readProgress(): Promise<void> {
    const progress = await this.#findProgressInTime();
    for (const recent of progress?.recentEvents ?? []) this.accept(recent);
  }

  /** The run's progress, or none when its read fails or takes longer than the limit. */
  async #findProgressInTime(): Promise<ExperimentRunProgressState | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error("The run's progress was not read in time")),
        PROGRESS_READ_LIMIT_MS,
      );
    });
    try {
      return await Promise.race([this.#deps.findProgress(), limit]);
    } catch (error) {
      logger.warn({ error }, "Could not read a run's missing frames from its progress");
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Goes on from the first frame held; a later gap among the held ones gets a wait of its own. */
  #passOverGap(): void {
    logger.warn({ afterSeq: this.#lastSeq }, "A run's stream goes on without a frame it missed");
    const firstHeld = Math.min(...this.#early.keys());
    for (let seq = this.#lastSeq + 1; seq < firstHeld; seq++) this.#passedOver.add(seq);
    this.#lastSeq = firstHeld - 1;
    this.#releaseNext();
  }
}
