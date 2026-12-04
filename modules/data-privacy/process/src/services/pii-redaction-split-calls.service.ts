import { AcquireAbortedError, ConcurrencyLimiter, QueueFullError } from "@langwatch/limiter";
import type { PIIRedactionLevel } from "@langwatch/trace-contract";

import { failureOutcomeOf, MODEL_CALL_RULES } from "../rules/pii-redaction-model.rules.ts";
import {
  estimatedSpanMs,
  fewestFittingSlots,
  PII_REDACTION_MODEL_ABORTED_SLOT_HOLD_MS,
  type PieceAnswer,
  pieceTextOf,
  type SplitCall,
} from "../rules/pii-redaction-split.rules.ts";
import type { AttemptVerdict } from "./pii-redaction-model-retry.service.ts";
import type { PresidioRedactionService } from "./presidio-redaction.service.ts";

/**
 * How a split span's calls ended: every answer, or the first failure that ends the span;
 * `breaker_open` when a call about to send found the breaker no longer admits it.
 */
type SpanOutcome =
  | Readonly<{ kind: "answered"; answers: PieceAnswer[]; callDurationsMs: number[] }>
  | Readonly<{
      kind: "failed";
      reason: "timeout" | "throttled" | "error" | "breaker_open";
      error?: unknown;
    }>;

/**
 * How an evaluator text's queued calls ended: as a span's, or `deadline` (the caller's deadline
 * passed first; the model is not blamed) or `busy` (the slot queue itself was full), which says
 * whether a call had already gone out.
 */
type SplitOutcome =
  | SpanOutcome
  | Readonly<{ kind: "failed"; reason: "deadline"; error?: unknown }>
  | Readonly<{ kind: "failed"; reason: "busy"; dispatched: boolean; error?: unknown }>;

/** One try of a split span: its answers, or why it failed and what that says of the model. */
type SplitAttempt =
  | Extract<SpanOutcome, { kind: "answered" }>
  | Readonly<{
      kind: "failed";
      reason: "busy" | "timeout" | "throttled" | "error" | "breaker_open";
      verdict: AttemptVerdict;
      error?: unknown;
    }>;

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

/** Calls and span slots that may wait for a split slot at once (ADR-207, ADR-213). */
const SPLIT_QUEUE = 1_000;

/**
 * A split span's calls to the one model endpoint (ADR-207) over the process's split slots: the
 * slots held before any call, waited for within the span's one budget for its wait and calls.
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
    mayCall,
  }: {
    input: SplitCallsInput;
    calls: readonly SplitCall[];
    deadline: AbortSignal;
    onUnavailable: () => void;
    /** Asked as each call is about to send: false ends the run as `breaker_open`. */
    mayCall: () => boolean;
  }): Promise<SplitOutcome> {
    const run = this.#splitRun({ input, calls, onUnavailable, mayCall });
    const onDeadline = () => run.end({ kind: "failed", reason: "deadline" });
    const settled = run.settled.finally(() => deadline.removeEventListener("abort", onDeadline));
    if (deadline.aborted) onDeadline();
    else deadline.addEventListener("abort", onDeadline, { once: true });
    const slots = this.canSplit() ? this.slots : this.oneAtATime;
    for (const splitCall of calls) {
      const task = () => (run.ended ? Promise.resolve(true) : runSplitCall({ run, splitCall }));
      slots.run({ task, signal: run.signal }).catch((error: unknown) => {
        if (!(error instanceof QueueFullError)) return;
        run.end({ kind: "failed", reason: "busy", dispatched: run.dispatched, error });
      });
    }
    return settled;
  }

  /** A run whose `end` aborts its calls and settles `settled` once, with the first outcome. */
  #splitRun({
    input,
    calls,
    onUnavailable,
    mayCall,
  }: {
    input: SplitCallsInput;
    calls: readonly SplitCall[];
    onUnavailable: () => void;
    mayCall: () => boolean;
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
      dispatched: false,
      onUnavailable,
      mayCall,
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
   * The slots a span runs on (ADR-207 decision 9): every free one it can use, or else the fewest
   * that fit its budget, waited for only as long as the wait and the calls still fit. `busy` when
   * they cannot, and nothing was sent.
   */
  reserve({
    calls,
    onWait,
  }: {
    calls: readonly SplitCall[];
    /** Told when the span queues for its slots rather than finding them free. */
    onWait: () => void;
  }): Promise<SlotHold | "busy"> {
    const needed = fewestFittingSlots({ calls, maxSlots: this.slots.capacity() });
    if (needed < 1) return Promise.resolve("busy");
    const free = this.freeSlots();
    const slots = free >= needed ? Math.min(free, calls.length) : needed;
    if (free >= slots) return holdSlots({ limiter: this.slots, slots, waitMs: 0 });
    const waitMs = MODEL_CALL_RULES.split.budgetMs - estimatedSpanMs({ calls, slots });
    if (waitMs <= 0) return Promise.resolve("busy");
    onWait();
    return holdSlots({ limiter: this.slots, slots, waitMs });
  }

  /**
   * One try of a split span (ADR-207 v6): its slots, then its calls within what is left of the
   * 50 s. A sibling's timeout or throttle after the try ended still reaches `onLateUnavailable`.
   */
  async attempt({
    input,
    calls,
    onWait,
    onLateUnavailable,
    mayCall,
  }: {
    input: SplitCallsInput;
    calls: readonly SplitCall[];
    onWait: () => void;
    onLateUnavailable: () => void;
    /** Asked as each call is about to send, after any wait for slots. */
    mayCall: () => boolean;
  }): Promise<SplitAttempt> {
    const startedAt = performance.now();
    const hold = await this.reserve({ calls, onWait });
    if (hold === "busy") return { kind: "failed", reason: "busy", verdict: "untried" };
    const late = { settled: false, unavailable: false };
    const onUnavailable = () => {
      late.unavailable = true;
      if (late.settled) onLateUnavailable();
    };
    const budgetMs = MODEL_CALL_RULES.split.budgetMs - (performance.now() - startedAt);
    const outcome = await this.run({ input, calls, hold, budgetMs, onUnavailable, mayCall });
    late.settled = true;
    if (outcome.kind === "answered") return outcome;
    if (late.unavailable) return { ...outcome, verdict: "unavailable" };
    if (outcome.reason === "breaker_open") return { ...outcome, verdict: "unblamed" };
    return { ...outcome, verdict: outcome.reason === "error" ? "refusal" : "unavailable" };
  }

  /**
   * The span's calls on the slots it holds, each slot running calls one after another, within
   * `budgetMs`. Resolves at the first failure or the budget's end; calls still running finish.
   */
  run({
    input,
    calls,
    hold,
    budgetMs,
    onUnavailable,
    mayCall = () => true,
  }: {
    input: SplitCallsInput;
    calls: readonly SplitCall[];
    hold: SlotHold;
    budgetMs: number;
    onUnavailable: () => void;
    mayCall?: () => boolean;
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
        dispatched: false,
        onUnavailable,
        mayCall,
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
      const budget = setTimeout(() => run.end({ kind: "failed", reason: "timeout" }), budgetMs);
      hold.start(() => runSplitSlot(run));
    });
  }
}

/** Slots a span holds before any call: `start` runs its work on each, `release` frees them. */
export type SlotHold = Readonly<{
  slots: number;
  start: (work: () => Promise<void>) => void;
  release: () => void;
}>;

/** A held slot's handle: its work to run, or nothing to free it unused. */
type GiveWork = (work: (() => Promise<void>) | undefined) => void;

/**
 * Takes `slots` slots of `limiter`, all or none: each held slot waits for its work. When the
 * rest are not held within `waitMs`, the held ones are freed and the queued ones withdrawn.
 */
function holdSlots({
  limiter,
  slots,
  waitMs,
}: {
  limiter: ConcurrencyLimiter;
  slots: number;
  waitMs: number;
}): Promise<SlotHold | "busy"> {
  return new Promise((resolve) => {
    const wait = slotWait({ slots, waitMs, resolve });
    for (let slot = 0; slot < slots; slot++) {
      limiter.run({ task: wait.task, signal: wait.withdrawn }).catch((error: unknown) => {
        if (!(error instanceof AcquireAbortedError)) wait.giveUp();
      });
    }
  });
}

/** One all-or-none wait for `slots` slots: settles `resolve` once, held or `busy`. */
function slotWait({
  slots,
  waitMs,
  resolve,
}: {
  slots: number;
  waitMs: number;
  resolve: (hold: SlotHold | "busy") => void;
}) {
  const withdraw = new AbortController();
  const held: GiveWork[] = [];
  let done = false;
  const settle = (hold: SlotHold | "busy") => {
    done = true;
    clearTimeout(timer);
    resolve(hold);
  };
  const giveUp = () => {
    if (done) return;
    withdraw.abort();
    held.splice(0).forEach((give) => give(undefined));
    settle("busy");
  };
  const timer = waitMs > 0 ? setTimeout(giveUp, waitMs) : undefined;
  const onHeld = (give: GiveWork) => {
    if (done) return give(undefined);
    held.push(give);
    if (held.length < slots) return;
    const own = held.slice();
    settle({
      slots,
      start: (work) => own.forEach((each) => each(work)),
      release: () => own.forEach((each) => each(undefined)),
    });
  };
  const task = async () => {
    const work = await new Promise<(() => Promise<void>) | undefined>(onHeld);
    await work?.();
  };
  return { task, giveUp, withdrawn: withdraw.signal };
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
  /** Whether any call has gone out to the model. */
  dispatched: boolean;
  readonly answer: (call: SplitCall) => Promise<PieceAnswer[]>;
  readonly end: (outcome: SpanOutcome) => void;
  /** A call timed out or was throttled, even after the span ended: the breaker must hear it. */
  readonly onUnavailable: () => void;
  /** Whether the breaker still lets the run's calls through; read just before each one sends. */
  readonly mayCall: () => boolean;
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
  if (!run.mayCall()) {
    run.end({ kind: "failed", reason: "breaker_open" });
    return false;
  }
  run.dispatched = true;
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
