import { ConcurrencyLimiter, QueueFullError } from "@langwatch/limiter";

import { failureOutcomeOf, MODEL_CALL_RULES } from "../rules/pii-redaction-model.rules.ts";
import {
  PII_REDACTION_MODEL_ABORTED_SLOT_HOLD_MS,
  type PieceAnswer,
  pieceTextOf,
  type SplitCall,
} from "../rules/pii-redaction-split.rules.ts";
import type { PiiModelExchangeService } from "./pii-model-exchange.service.ts";

/** How one call of a split text ended, once it ends the run: every answer, or the first failure. */
type CallOutcome =
  | Readonly<{ kind: "answered"; answers: PieceAnswer[]; callDurationsMs: number[] }>
  | Readonly<{ kind: "failed"; reason: "timeout" | "throttled" | "error"; error?: unknown }>;

/**
 * How a split text's queued calls ended: as its calls did, or `deadline` (the caller's deadline
 * passed first; the model is not blamed) or `busy` (the slot queue itself was full).
 */
export type SplitOutcome =
  | CallOutcome
  | Readonly<{ kind: "failed"; reason: "deadline" | "busy"; error?: unknown }>;

/** What a split text's calls send of its batch. */
type SplitCallsInput = {
  texts: readonly string[];
  entities?: readonly string[] | undefined;
  /** An evaluator's threshold (ADR-211); a redaction span keeps the exchange's default. */
  minThreshold?: number | undefined;
  projectId?: string | undefined;
};

/** Split slots a process has: the split row of the context table (ADR-207 decision 9). */
const SPLIT_SLOTS = MODEL_CALL_RULES.split.slots ?? 0;

/** Split calls that may wait for a slot at once, spans and evaluator checks alike. */
const SPLIT_QUEUE = 1_000;

/**
 * A split text's calls to the one model endpoint (ADR-207) over the process's split slots, each
 * call waiting in the slot queue until the caller's deadline.
 */
export class PiiRedactionSplitCallsService {
  static create(input: {
    model: PiiModelExchangeService;
    slots?: ConcurrencyLimiter | undefined;
  }): PiiRedactionSplitCallsService {
    return new PiiRedactionSplitCallsService({
      model: input.model,
      slots:
        input.slots ??
        new ConcurrencyLimiter({ maxConcurrent: SPLIT_SLOTS, maxQueued: SPLIT_QUEUE }),
    });
  }

  private readonly model: PiiModelExchangeService;
  /** Per process: the split calls in flight, the same slots for every span (decision 9). */
  private readonly slots: ConcurrencyLimiter;

  private constructor(input: { model: PiiModelExchangeService; slots: ConcurrencyLimiter }) {
    this.model = input.model;
    this.slots = input.slots;
  }

  /**
   * A split text's calls, each waiting in the slot queue, so a busy process delays the text
   * instead of failing it. Resolves at the first failure, or as `deadline` aborts.
   */
  runQueued({
    input,
    calls,
    deadline,
    onUnavailable,
  }: {
    input: SplitCallsInput;
    calls: readonly SplitCall[];
    deadline: AbortSignal;
    onUnavailable: () => void;
  }): Promise<SplitOutcome> {
    const run = this.#splitRun({ input, calls, onUnavailable });
    const onDeadline = () => run.end({ kind: "failed", reason: "deadline" });
    const settled = run.settled.finally(() => deadline.removeEventListener("abort", onDeadline));
    if (deadline.aborted) onDeadline();
    else deadline.addEventListener("abort", onDeadline, { once: true });
    for (const splitCall of calls) {
      const task = () => (run.ended ? Promise.resolve(true) : runSplitCall({ run, splitCall }));
      this.slots.run({ task, signal: run.signal }).catch((error: unknown) => {
        if (error instanceof QueueFullError) run.end({ kind: "failed", reason: "busy", error });
      });
    }
    return settled;
  }

  /** A run whose `end` aborts its calls and settles `settled` once, with the first outcome. */
  #splitRun({
    input,
    calls,
    onUnavailable,
  }: {
    input: SplitCallsInput;
    calls: readonly SplitCall[];
    onUnavailable: () => void;
  }): QueuedRun {
    const model = this.model;
    const abort = new AbortController();
    let resolve: (outcome: SplitOutcome) => void = () => undefined;
    const settled = new Promise<SplitOutcome>((done) => (resolve = done));
    const run: QueuedRun = {
      calls,
      next: 0,
      answers: [],
      callDurationsMs: [],
      ended: false,
      onUnavailable,
      signal: abort.signal,
      settled,
      answer: (splitCall) =>
        model.answers({
          pieces: splitCall.pieces,
          textOf: (piece) => pieceTextOf({ texts: input.texts, piece }),
          entities: input.entities,
          minThreshold: input.minThreshold,
          projectId: input.projectId,
          signal: abort.signal,
        }),
      end: (outcome) => {
        if (run.ended) return;
        run.ended = true;
        abort.abort();
        resolve(outcome);
      },
    };
    return run;
  }
}

/** A split text's run, ending on its calls' outcomes or the deadline, settling `settled`. */
type QueuedRun = SplitRun &
  Readonly<{ end: (outcome: SplitOutcome) => void; settled: Promise<SplitOutcome> }>;

/** One split text's calls as the slots share them. */
type SplitRun = {
  readonly calls: readonly SplitCall[];
  next: number;
  readonly answers: PieceAnswer[];
  readonly callDurationsMs: number[];
  ended: boolean;
  readonly answer: (call: SplitCall) => Promise<PieceAnswer[]>;
  readonly end: (outcome: CallOutcome) => void;
  /** A call timed out or was throttled, even after the run ended: the breaker must hear it. */
  readonly onUnavailable: () => void;
  /** Aborts when the run cut its own calls: such a failure says nothing about the model. */
  readonly signal: AbortSignal;
};

/**
 * One call; false when it failed. A call our abort rejected keeps its slot until the model's
 * own deadline has passed, so the slots never count as free what the model may still run.
 */
async function runSplitCall({
  run,
  splitCall,
}: {
  run: SplitRun;
  splitCall: SplitCall;
}): Promise<boolean> {
  // Monotonic, as the single call's: a wall-clock step never makes a duration or a hold wrong.
  const startedAt = performance.now();
  try {
    // One answer per piece, or `answers` threw: a missing one fails the span, never stores raw.
    const answered = await run.answer(splitCall);
    run.callDurationsMs.push(Math.round(performance.now() - startedAt));
    run.answers.push(...answered);
    if (run.callDurationsMs.length === run.calls.length) {
      run.end({ kind: "answered", answers: run.answers, callDurationsMs: run.callDurationsMs });
    }
    return true;
  } catch (error) {
    const cut = run.signal.aborted;
    const reason = cut ? "error" : failureOutcomeOf(error);
    if (reason !== "error") run.onUnavailable();
    run.end({ kind: "failed", reason, error });
    const holdMs = startedAt + PII_REDACTION_MODEL_ABORTED_SLOT_HOLD_MS - performance.now();
    if ((cut || reason === "timeout") && holdMs > 0) {
      await new Promise((wake) => setTimeout(wake, holdMs));
    }
    return false;
  }
}
