import { ConcurrencyLimiter, QueueFullError } from "@langwatch/limiter";
import type { PIIRedactionLevel } from "@langwatch/trace-contract";

import { failureOutcomeOf, MODEL_CALL_RULES } from "../rules/pii-redaction-model.rules.ts";
import {
  PII_REDACTION_MODEL_ABORTED_SLOT_HOLD_MS,
  type PieceAnswer,
  pieceTextOf,
  type SplitCall,
} from "../rules/pii-redaction-split.rules.ts";
import type { PresidioRedactionService } from "./presidio-redaction.service.ts";

/** How a split span's calls ended: every answer, or the first failure that ends the span. */
type SpanOutcome =
  | Readonly<{ kind: "answered"; answers: PieceAnswer[]; callDurationsMs: number[] }>
  | Readonly<{ kind: "failed"; reason: "timeout" | "throttled" | "error"; error?: unknown }>;

/**
 * How an evaluator text's queued calls ended: as a span's, or `deadline` (the caller's deadline
 * passed first; the model is not blamed) or `busy` (the slot queue itself was full).
 */
type SplitOutcome =
  | SpanOutcome
  | Readonly<{ kind: "failed"; reason: "deadline" | "busy"; error?: unknown }>;

/** What a split span's calls send of its batch. */
type SplitCallsInput = {
  texts: readonly string[];
  piiRedactionLevel: PIIRedactionLevel;
  entities?: readonly string[] | undefined;
  /** An evaluator's threshold (ADR-213); a redaction span keeps the exchange's default. */
  minThreshold?: number | undefined;
  projectId?: string | undefined;
  /** The caller's own deadline or cancel: every call of the span stops with it. */
  signal?: AbortSignal | undefined;
};

/** Split slots a process has: the split row of the context table (ADR-207 decision 9). */
const SPLIT_SLOTS = MODEL_CALL_RULES.split.slots ?? 0;

/**
 * Evaluator calls that may wait for a split slot at once (ADR-213). A span never queues: it takes
 * free slots or none, and a slot is handed to a waiting call first, so a span sees it as taken.
 */
const SPLIT_QUEUE = 1_000;

/**
 * A split span's calls to the one model endpoint (ADR-207) over the process's split slots: the
 * free slots taken at once, never waited for, and one budget for every call of the span.
 */
export class PiiRedactionSplitCallsService {
  static create(input: {
    model: PresidioRedactionService;
    slots?: ConcurrencyLimiter | undefined;
  }): PiiRedactionSplitCallsService {
    return new PiiRedactionSplitCallsService({
      model: input.model,
      slots:
        input.slots ??
        new ConcurrencyLimiter({ maxConcurrent: SPLIT_SLOTS, maxQueued: SPLIT_QUEUE }),
    });
  }

  private readonly model: PresidioRedactionService;
  /** Per process: the split calls in flight, the same slots for every span (decision 9). */
  private readonly slots: ConcurrencyLimiter;
  /** A channel that cannot split (ADR-207 decision 8) takes an evaluator's calls one by one. */
  private readonly oneAtATime = new ConcurrencyLimiter({
    maxConcurrent: 1,
    maxQueued: SPLIT_QUEUE,
  });

  private constructor(input: { model: PresidioRedactionService; slots: ConcurrencyLimiter }) {
    this.model = input.model;
    this.slots = input.slots;
  }

  /** Whether the model's one channel takes split calls (decision 8). */
  canSplit(): boolean {
    return this.model.canSplit();
  }

  /**
   * An evaluator text's calls (ADR-213), each waiting in the slot queue, so a busy process delays
   * the check instead of failing it. Resolves at the first failure, or as `deadline` aborts.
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
    const slots = this.canSplit() ? this.slots : this.oneAtATime;
    for (const splitCall of calls) {
      const task = () => (run.ended ? Promise.resolve(true) : runSplitCall({ run, splitCall }));
      slots.run({ task, signal: run.signal }).catch((error: unknown) => {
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
          piiRedactionLevel: input.piiRedactionLevel,
          entities: input.entities,
          minThreshold: input.minThreshold,
          projectId: input.projectId,
          signal: abort.signal,
          oneAtATime: true,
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

  /** How many split slots are free now. */
  freeSlots(): number {
    return this.slots.capacity() - this.slots.stats().inFlight;
  }

  /**
   * The span's calls over `slots` slots it takes now, each slot running calls one after another.
   * Resolves at the first failure or the budget's end; calls still running finish on their own.
   */
  run({
    input,
    calls,
    slots,
    onUnavailable,
  }: {
    input: SplitCallsInput;
    calls: readonly SplitCall[];
    slots: number;
    onUnavailable: () => void;
  }): Promise<SpanOutcome> {
    const model = this.model;
    const abort = new AbortController();
    if (input.signal?.aborted) abort.abort();
    input.signal?.addEventListener("abort", () => abort.abort(), { once: true });
    return new Promise<SpanOutcome>((resolve) => {
      const run: SplitRun = {
        calls,
        next: 0,
        answers: [],
        callDurationsMs: [],
        ended: false,
        onUnavailable,
        signal: abort.signal,
        answer: (splitCall) =>
          model.answers({
            pieces: splitCall.pieces,
            textOf: (piece) => pieceTextOf({ texts: input.texts, piece }),
            piiRedactionLevel: input.piiRedactionLevel,
            entities: input.entities,
            minThreshold: input.minThreshold,
            projectId: input.projectId,
            signal: abort.signal,
          }),
        end: (outcome) => {
          if (run.ended) return;
          run.ended = true;
          clearTimeout(budget);
          if (outcome.kind === "failed" && outcome.reason === "timeout") abort.abort();
          resolve(outcome);
        },
      };
      const budget = setTimeout(
        () => run.end({ kind: "failed", reason: "timeout" }),
        MODEL_CALL_RULES.split.budgetMs,
      );
      for (let slot = 0; slot < slots; slot++) {
        void this.slots.run({ task: () => runSplitSlot(run) }).catch(() => void 0);
      }
    });
  }
}

/** An evaluator text's run: a span's, ending on its own outcomes too, settling `settled`. */
type QueuedRun = SplitRun &
  Readonly<{ end: (outcome: SplitOutcome) => void; settled: Promise<SplitOutcome> }>;

/** One split span's calls as its slots share them. */
type SplitRun = {
  readonly calls: readonly SplitCall[];
  next: number;
  readonly answers: PieceAnswer[];
  readonly callDurationsMs: number[];
  ended: boolean;
  readonly answer: (call: SplitCall) => Promise<PieceAnswer[]>;
  readonly end: (outcome: SpanOutcome) => void;
  /** A call timed out or was throttled, even after the span ended: the breaker must hear it. */
  readonly onUnavailable: () => void;
  /** Aborts when the run cut its own calls: such a failure says nothing about the model. */
  readonly signal: AbortSignal;
};

/** One slot: the span's next call until none is left, the span ended or a call failed. */
async function runSplitSlot(run: SplitRun): Promise<void> {
  while (!run.ended && run.next < run.calls.length) {
    const splitCall = run.calls[run.next++];
    if (!splitCall || !(await runSplitCall({ run, splitCall }))) return;
  }
}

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
