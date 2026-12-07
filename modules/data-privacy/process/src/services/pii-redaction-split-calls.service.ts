import { ConcurrencyLimiter, QueueFullError } from "@langwatch/limiter";
import type { PIIRedactionLevel } from "@langwatch/trace-contract";

import {
  failureOutcomeOf,
  MODEL_CALL_RULES,
  type SplitRunRules,
  throttleWaitMsOf,
  type ThrottleWaits,
} from "../rules/pii-redaction-model.rules.ts";
import {
  PII_REDACTION_MODEL_ABORTED_SLOT_HOLD_MS,
  type PieceAnswer,
  pieceTextOf,
  type SplitCall,
} from "../rules/pii-redaction-split.rules.ts";
import type { PiiAnalysisMetricsOtelService } from "./pii-analysis-metrics-otel.service.ts";
import type { PiiRedactionModelBreakersService } from "./pii-redaction-model-breakers.service.ts";
import type { PresidioRedactionService } from "./presidio-redaction.service.ts";

/** Why a run ended without every answer. */
type SplitFailureReason = "timeout" | "throttled" | "error" | "breaker_open" | "busy";

/**
 * How a text's split calls ended: every answer, or why not. `reason` is the failed piece's first
 * failure and `retryOutcome` its last; `atDeadline`: the deadline ended it, waiting for `reason`.
 */
export type SplitOutcome =
  | Readonly<{
      kind: "answered";
      answers: PieceAnswer[];
      callDurationsMs: number[];
      retried: boolean;
    }>
  | Readonly<{
      kind: "failed";
      reason: SplitFailureReason;
      retried: boolean;
      retryOutcome?: SplitFailureReason;
      atDeadline?: true;
      error?: unknown;
    }>;

/** What a run's calls send of its batch. */
type SplitCallsInput = {
  texts: readonly string[];
  piiRedactionLevel: PIIRedactionLevel;
  entities?: readonly string[] | undefined;
  /** An evaluator's threshold (ADR-213); a redaction span keeps the exchange's default. */
  minThreshold?: number | undefined;
  projectId?: string | undefined;
};

/** Split slots a process has: the split row of the context table (ADR-207 decision 9). */
const SPLIT_SLOTS = MODEL_CALL_RULES.split.slots ?? 0;

/** Calls that may wait for a split slot at once: eight for each of 1,250 long texts. */
const SPLIT_QUEUE = 10_000;

/** A try the model did not answer. */
type FailedCall = Readonly<{
  kind: "failed";
  reason: "timeout" | "throttled" | "error";
  error: unknown;
}>;

/** A try that was not sent: the breaker is open, the slot queue is full, or the run is over. */
type UnsentCall = Readonly<{ kind: "refused" | "full" | "over" }>;

/** One try of a piece. */
type CallOutcome =
  | Readonly<{ kind: "answered"; answers: PieceAnswer[]; durationMs: number }>
  | FailedCall
  | UnsentCall;

/** What keeps a piece waiting between its sends: a full model, or only the open breaker. */
type PieceWait = "throttled" | "breaker_open";

/** One text's or span's calls, as its workers share them. */
type SplitRun = {
  readonly input: SplitCallsInput;
  readonly calls: readonly SplitCall[];
  readonly rules: SplitRunRules;
  readonly slots: ConcurrencyLimiter;
  readonly isReadable: (answer: PieceAnswer) => boolean;
  readonly answers: PieceAnswer[];
  readonly callDurationsMs: number[];
  next: number;
  ended: boolean;
  dispatched: boolean;
  retried: boolean;
  /** How many pieces wait now, by what keeps them. */
  readonly waiting: Record<PieceWait, number>;
  /** Aborts at the deadline: calls in flight stop, and their failure blames nothing. */
  readonly deadline: AbortSignal;
  /** Aborts once the run ended, so its waits stop; a call in flight is left to finish. */
  readonly over: AbortController;
  readonly end: (outcome: SplitOutcome) => void;
};

/**
 * A long text's calls to the one model endpoint (ADR-207) over the process's split slots. Each
 * call waits for a slot of its own, so long texts share the slots in turn, and a failed piece is
 * tried again by itself. Redaction spans and evaluator checks differ only by their rules.
 */
export class PiiRedactionSplitCallsService {
  static create(input: {
    model: PresidioRedactionService;
    breakers: PiiRedactionModelBreakersService;
    metrics: Pick<PiiAnalysisMetricsOtelService, "modelPressure">;
    slots?: ConcurrencyLimiter | undefined;
  }): PiiRedactionSplitCallsService {
    return new PiiRedactionSplitCallsService({
      ...input,
      slots:
        input.slots ??
        new ConcurrencyLimiter({ maxConcurrent: SPLIT_SLOTS, maxQueued: SPLIT_QUEUE }),
    });
  }

  private readonly model: PresidioRedactionService;
  private readonly breakers: PiiRedactionModelBreakersService;
  private readonly metrics: Pick<PiiAnalysisMetricsOtelService, "modelPressure">;
  /** Per process: the split calls in flight, the same slots for every text (decision 9). */
  private readonly slots: ConcurrencyLimiter;
  /** A channel that cannot split (ADR-207 decision 8) takes an evaluator's calls one by one. */
  private readonly oneAtATime = new ConcurrencyLimiter({
    maxConcurrent: 1,
    maxQueued: SPLIT_QUEUE,
  });

  private constructor(input: {
    model: PresidioRedactionService;
    breakers: PiiRedactionModelBreakersService;
    metrics: Pick<PiiAnalysisMetricsOtelService, "modelPressure">;
    slots: ConcurrencyLimiter;
  }) {
    this.model = input.model;
    this.breakers = input.breakers;
    this.metrics = input.metrics;
    this.slots = input.slots;
  }

  /** Whether the model's one channel takes split calls (decision 8). */
  canSplit(): boolean {
    return this.model.canSplit();
  }

  /**
   * Every call of one text or span. Resolves with all the answers, at the first piece that used
   * up its tries, or as `deadline` aborts; a sibling call still running keeps its slot meanwhile.
   */
  run({
    input,
    calls,
    deadline,
    rules,
    isReadable = () => true,
  }: {
    input: SplitCallsInput;
    calls: readonly SplitCall[];
    deadline: AbortSignal;
    rules: SplitRunRules;
    /** Whether an answer can be used; one that cannot counts as the model refusing the piece. */
    isReadable?: (answer: PieceAnswer) => boolean;
  }): Promise<SplitOutcome> {
    return new Promise((resolve) => {
      const over = new AbortController();
      const slots = this.canSplit() ? this.slots : this.oneAtATime;
      const run: SplitRun = {
        input,
        calls,
        rules,
        slots,
        isReadable,
        answers: [],
        callDurationsMs: [],
        next: 0,
        ended: false,
        dispatched: false,
        retried: false,
        waiting: { throttled: 0, breaker_open: 0 },
        deadline,
        over,
        end: (outcome) => {
          if (run.ended) return;
          run.ended = true;
          deadline.removeEventListener("abort", onDeadline);
          over.abort();
          resolve(outcome);
        },
      };
      const onDeadline = () => run.end(outcomeAtDeadline(run));
      if (deadline.aborted) return onDeadline();
      deadline.addEventListener("abort", onDeadline, { once: true });
      if (slots.stats().inFlight >= slots.capacity()) this.metrics.modelPressure("slot_wait");
      const workers = Math.min(slots.capacity(), calls.length);
      for (let worker = 0; worker < workers; worker++) void this.#work(run);
      if (workers === 0) endIfAnswered(run);
    });
  }

  /** One worker: the run's next piece, each on a slot of its own, until none is left. */
  async #work(run: SplitRun): Promise<void> {
    while (!run.ended && run.next < run.calls.length) {
      const splitCall = run.calls[run.next++];
      if (splitCall) await this.#answerPiece({ run, splitCall });
    }
  }

  /** One piece until it is answered, its tries are used up or the run is over. */
  async #answerPiece({ run, splitCall }: { run: SplitRun; splitCall: SplitCall }): Promise<void> {
    const failures: FailedCall[] = [];
    while (!run.ended) {
      const outcome = await this.#onSlot({ run, splitCall, isRetry: failures.length > 0 });
      if (run.ended || outcome.kind === "over") return;
      if (outcome.kind === "answered") {
        if (failures.length > 0) this.metrics.modelPressure("retry_succeeded");
        run.answers.push(...outcome.answers);
        run.callDurationsMs.push(outcome.durationMs);
        return endIfAnswered(run);
      }
      if (outcome.kind === "failed") failures.push(outcome);
      await this.#waitOrEnd({ run, outcome, failures });
    }
  }

  /**
   * What an unanswered call leads to: the wait before the next one, or the run's end. A redaction
   * span waits for a full model and for an open breaker, and neither uses up a try. An evaluator
   * check waits for neither: a throttle uses up a try, and an open breaker ends it.
   */
  async #waitOrEnd({
    run,
    outcome,
    failures,
  }: {
    run: SplitRun;
    outcome: FailedCall | UnsentCall;
    failures: readonly FailedCall[];
  }): Promise<void> {
    const { triesPerPiece, throttleWaits, waitsForBreaker } = run.rules;
    const isThrottled = failures.at(-1)?.reason === "throttled";
    if (outcome.kind === "failed") {
      const throttles = failures.filter(({ reason }) => reason === "throttled").length;
      if (throttleWaits && isThrottled) {
        const wait = throttleWait({ run, waits: throttleWaits, throttles });
        return waitingFor({ run, reason: "throttled", wait });
      }
      const tries = throttleWaits ? failures.length - throttles : failures.length;
      if (tries >= triesPerPiece) run.end(failedRun({ run, failures }));
      return;
    }
    if (outcome.kind === "refused" && waitsForBreaker) {
      const wait = this.breakers.waitToAsk({ kind: "split", signal: run.over.signal });
      return waitingFor({ run, reason: isThrottled ? "throttled" : "breaker_open", wait });
    }
    const stopped = outcome.kind === "full" ? "busy" : "breaker_open";
    run.end(failedRun({ run, failures, stopped }));
  }

  /**
   * One try on one slot, waited for in the queue unless the breaker is open or opens meanwhile.
   * Settles as the call does; the slot stays taken after a call our abort rejected until the
   * model's own deadline has passed, so no slot counts as free what the model may still run.
   */
  #onSlot({
    run,
    splitCall,
    isRetry,
  }: {
    run: SplitRun;
    splitCall: SplitCall;
    isRetry: boolean;
  }): Promise<CallOutcome> {
    if (this.breakers.isRefusing("split")) return Promise.resolve({ kind: "refused" });
    return new Promise((settle) => {
      const queued = new AbortController();
      const leave = () => queued.abort();
      const stopListening = this.breakers.onOpen({ kind: "split", listener: leave });
      run.over.signal.addEventListener("abort", leave, { once: true });
      const left = () => {
        stopListening();
        run.over.signal.removeEventListener("abort", leave);
      };
      const task = async () => {
        left();
        // Monotonic, as the single call's: a wall-clock step never makes a duration or hold wrong.
        const startedAt = performance.now();
        const outcome = await this.#call({ run, splitCall, isRetry, startedAt });
        settle(outcome);
        const cut =
          outcome.kind === "failed" && (outcome.reason === "timeout" || run.deadline.aborted);
        const holdMs = startedAt + PII_REDACTION_MODEL_ABORTED_SLOT_HOLD_MS - performance.now();
        if (cut && holdMs > 0) await new Promise((wake) => setTimeout(wake, holdMs));
      };
      run.slots.run({ task, signal: queued.signal }).catch((error: unknown) => {
        left();
        if (error instanceof QueueFullError) return settle({ kind: "full" });
        settle({ kind: run.ended ? "over" : "refused" });
      });
    });
  }

  /** The call itself, if the breaker admits it now; its end settles the breaker. */
  async #call({
    run,
    splitCall,
    isRetry,
    startedAt,
  }: {
    run: SplitRun;
    splitCall: SplitCall;
    isRetry: boolean;
    startedAt: number;
  }): Promise<CallOutcome> {
    if (run.ended) return { kind: "over" };
    const admission = this.breakers.admit("split");
    if (admission === "refused") return { kind: "refused" };
    run.dispatched = true;
    if (isRetry) {
      run.retried = true;
      this.metrics.modelPressure("retry");
    }
    try {
      const answers = await this.model.answers({
        ...run.input,
        pieces: splitCall.pieces,
        textOf: (piece) => pieceTextOf({ texts: run.input.texts, piece }),
        signal: run.deadline,
        oneAtATime: run.slots === this.oneAtATime,
      });
      this.breakers.settle({ kind: "split", admission, unavailable: false });
      if (!answers.every(run.isReadable)) {
        return { kind: "failed", reason: "error", error: new Error("unreadable model answer") };
      }
      return { kind: "answered", answers, durationMs: Math.round(performance.now() - startedAt) };
    } catch (error) {
      const reason = failureOutcomeOf(error);
      // A call the run's own deadline cut says nothing about the model.
      if (run.deadline.aborted) {
        this.breakers.release({ kind: "split", admission });
      } else {
        this.breakers.settle({ kind: "split", admission, unavailable: reason !== "error" });
      }
      return { kind: "failed", reason, error };
    }
  }
}

/** Ends the run once every call is answered: one answer per piece, or the call had thrown. */
function endIfAnswered(run: SplitRun): void {
  if (run.callDurationsMs.length < run.calls.length) return;
  const { answers, callDurationsMs, retried } = run;
  run.end({ kind: "answered", answers, callDurationsMs, retried });
}

/** A run whose piece is out of tries, or `stopped` before its next one. */
function failedRun({
  run,
  failures,
  stopped,
}: {
  run: SplitRun;
  failures: readonly FailedCall[];
  stopped?: "busy" | "breaker_open";
}): SplitOutcome {
  const [first] = failures;
  const last = stopped ?? failures.at(-1)?.reason;
  return {
    kind: "failed",
    reason: first?.reason ?? stopped ?? "error",
    retried: run.retried,
    ...(failures.length > 0 && run.retried && last ? { retryOutcome: last } : {}),
    ...(first ? { error: first.error } : {}),
  };
}

/**
 * What held a run back as its deadline passed: a full model, the breaker, the slots, or its own
 * calls. A piece the breaker holds after a throttle is still held by the full model.
 */
function outcomeAtDeadline(run: SplitRun): SplitOutcome {
  return { kind: "failed", reason: reasonAtDeadline(run), retried: run.retried, atDeadline: true };
}

function reasonAtDeadline({ waiting, dispatched }: SplitRun): SplitFailureReason {
  if (waiting.throttled > 0) return "throttled";
  if (waiting.breaker_open > 0) return "breaker_open";
  return dispatched ? "timeout" : "busy";
}

/** Counts a piece as waiting for `reason` until `wait` is over. */
async function waitingFor({
  run,
  reason,
  wait,
}: {
  run: SplitRun;
  reason: PieceWait;
  wait: Promise<void>;
}): Promise<void> {
  run.waiting[reason]++;
  await wait;
  run.waiting[reason]--;
}

/** The wait before a throttled piece is sent again: doubling, jittered, over when the run is. */
function throttleWait({
  run,
  waits,
  throttles,
}: {
  run: SplitRun;
  waits: ThrottleWaits;
  throttles: number;
}): Promise<void> {
  if (run.ended) return Promise.resolve();
  const waitMs = throttleWaitMsOf({ waits, throttles, jitter: Math.random() });
  return new Promise((wake) => {
    const done = () => {
      clearTimeout(timer);
      run.over.signal.removeEventListener("abort", done);
      wake();
    };
    const timer = setTimeout(done, waitMs);
    run.over.signal.addEventListener("abort", done, { once: true });
  });
}
