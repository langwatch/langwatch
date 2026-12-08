import { ConcurrencyLimiter, QueueFullError } from "@langwatch/limiter";
import type { PIIRedactionLevel } from "@langwatch/trace-contract";

import {
  failureOutcomeOf,
  MODEL_CALL_RULES,
  PII_REDACTION_MODEL_ABORTED_SLOT_HOLD_MS,
  type PieceCallContext,
  type SplitRunRules,
  throttleWaitMsOf,
} from "../rules/pii-redaction-model.rules.ts";
import {
  shedOutcome,
  type SplitFailureReason,
  type SplitOutcome,
} from "../rules/pii-redaction-split-outcome.rules.ts";
import {
  type PieceAnswer,
  pieceTextOf,
  type SplitCall,
} from "../rules/pii-redaction-split.rules.ts";
import type { PiiAnalysisMetricsOtelService } from "./pii-analysis-metrics-otel.service.ts";
import type { PiiPieceAnswersService } from "./pii-piece-answers.service.ts";
import type { PiiRedactionModelBreakersService } from "./pii-redaction-model-breakers.service.ts";
import {
  PiiRedactionSplitTurnsService,
  type SpanQueue,
  type SpanTurns,
  type Turn,
  type TurnHolder,
} from "./pii-redaction-split-turns.service.ts";
import type { PresidioRedactionService } from "./presidio-redaction.service.ts";

/** What a run's calls send of its batch. */
type SplitCallsInput = {
  texts: readonly string[];
  piiRedactionLevel: PIIRedactionLevel;
  entities?: readonly string[] | undefined;
  /** An evaluator's threshold (ADR-213); a redaction span keeps the exchange's default. */
  minThreshold?: number | undefined;
  projectId?: string | undefined;
};

/** Evaluator checks that may wait for slots; a span's calls wait for a turn instead (v14). */
const SLOT_QUEUE = 10_000;

/** The slots a process has for one context's pieces: its row of the context table. */
function slotsOf(context: PieceCallContext): ConcurrencyLimiter {
  return new ConcurrencyLimiter({
    maxConcurrent: MODEL_CALL_RULES[context].slots ?? 0,
    maxQueued: SLOT_QUEUE,
  });
}

/** One `run`'s calls and how they are tried. */
type SplitRunInput = {
  input: SplitCallsInput;
  calls: readonly SplitCall[];
  deadline: AbortSignal;
  rules: SplitRunRules;
  /** A redaction span's: it takes its turn on the split slots, or is shed (ADR-207 v14). */
  queue?: SpanQueue | undefined;
  /** Whether an answer can be used; one that cannot counts as the model refusing the piece. */
  isReadable?: (answer: PieceAnswer) => boolean;
};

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

/** One piece of a run, on the worker that holds its turn. */
type PieceWork = Readonly<{ run: SplitRun; splitCall: SplitCall; holder: TurnHolder }>;

/** An answered piece to keep, and whether it took a retry. */
type Kept = Omit<PieceWork, "holder"> & {
  outcome: Extract<CallOutcome, { kind: "answered" }>;
  retried: boolean;
};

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
  /** Pieces whose last call was throttled and that were not sent again yet. */
  readonly throttled: Set<SplitCall>;
  /** Workers the open breaker holds back now. */
  heldByBreaker: number;
  /** Aborts at the deadline: calls in flight stop, and their failure blames nothing. */
  readonly deadline: AbortSignal;
  /** A redaction span's turns; absent for an evaluator's text. */
  readonly span: SpanTurns | undefined;
  /** Aborts once the run ended, so its waits stop; a call in flight is left to finish. */
  readonly over: AbortController;
  readonly end: (outcome: SplitOutcome) => void;
};

/**
 * A cut text's calls to the one model endpoint (ADR-207) over the process's slots. Each call waits
 * for a slot of its own (a redaction span's in its turn, v14), and a failed piece is tried again by
 * itself. Redaction spans and evaluator checks have slots and a breaker each (ADR-213).
 */
export class PiiRedactionSplitCallsService {
  static create(input: {
    model: PresidioRedactionService;
    breakers: PiiRedactionModelBreakersService;
    metrics: Pick<PiiAnalysisMetricsOtelService, "modelPressure">;
    /** Redaction spans' slots; the context table's count by default, as for checks. */
    slots?: ConcurrencyLimiter | undefined;
    /** Evaluator checks' slots. */
    checkSlots?: ConcurrencyLimiter | undefined;
    /** Earlier answers of pieces, reused instead of a call (ADR-213 v3). */
    pieceAnswers?: PiiPieceAnswersService | undefined;
  }): PiiRedactionSplitCallsService {
    return new PiiRedactionSplitCallsService({
      ...input,
      slots: {
        split: input.slots ?? slotsOf("split"),
        check: input.checkSlots ?? slotsOf("check"),
      },
    });
  }

  private readonly model: PresidioRedactionService;
  private readonly breakers: PiiRedactionModelBreakersService;
  private readonly metrics: Pick<PiiAnalysisMetricsOtelService, "modelPressure">;
  private readonly pieceAnswers: PiiPieceAnswersService | undefined;
  /** Per process: each context's calls in flight, the same slots for all its texts (decision 9). */
  private readonly slots: Readonly<Record<PieceCallContext, ConcurrencyLimiter>>;
  /** The order redaction spans take the split slots in, and whether one still fits (v14). */
  private readonly turns: PiiRedactionSplitTurnsService;
  /** A channel that cannot split (ADR-207 decision 8) takes an evaluator's calls one by one. */
  private readonly oneAtATime = new ConcurrencyLimiter({
    maxConcurrent: 1,
    maxQueued: SLOT_QUEUE,
  });

  private constructor(input: {
    model: PresidioRedactionService;
    breakers: PiiRedactionModelBreakersService;
    metrics: Pick<PiiAnalysisMetricsOtelService, "modelPressure">;
    slots: Readonly<Record<PieceCallContext, ConcurrencyLimiter>>;
    pieceAnswers?: PiiPieceAnswersService | undefined;
  }) {
    this.model = input.model;
    this.pieceAnswers = input.pieceAnswers;
    this.breakers = input.breakers;
    this.metrics = input.metrics;
    this.slots = input.slots;
    this.turns = PiiRedactionSplitTurnsService.create({ slots: input.slots.split.capacity() });
  }

  /** Whether the model's one channel takes split calls (decision 8). */
  canSplit(): boolean {
    return this.model.canSplit();
  }

  /**
   * Every call of one text or span. A call whose every piece has an earlier answer is not sent;
   * the others' answers are kept once all are in. Then as `#runCalls`.
   */
  run(input: SplitRunInput): Promise<SplitOutcome> {
    const { pieceAnswers } = this;
    const { projectId } = input.input;
    if (!pieceAnswers || !projectId) return this.#runCalls(input);
    return pieceAnswers.runAfterEarlierAnswers({
      scope: { ...input.input, projectId },
      texts: input.input.texts,
      calls: input.calls,
      isReadable: input.isReadable ?? (() => true),
      runCalls: (calls) => this.#runCalls({ ...input, calls }),
    });
  }

  /**
   * Every call given. Resolves with all the answers, at the first piece that used up its tries,
   * or as `deadline` aborts; a sibling call still running keeps its slot meanwhile.
   */
  #runCalls({
    input,
    calls,
    deadline,
    rules,
    queue,
    isReadable = () => true,
  }: SplitRunInput): Promise<SplitOutcome> {
    return new Promise((resolve) => {
      const over = new AbortController();
      const slots = this.canSplit() ? this.slots[rules.context] : this.oneAtATime;
      const onSplitSlots = slots === this.slots.split;
      const admission = this.turns.admit({ onSplitSlots, queue, calls });
      if (admission.kind === "backlog") return resolve(shedOutcome());
      const { span } = admission;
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
        throttled: new Set(),
        heldByBreaker: 0,
        deadline,
        span,
        over,
        end: (outcome) => {
          if (run.ended) return;
          run.ended = true;
          this.turns.leave(span);
          deadline.removeEventListener("abort", onDeadline);
          over.abort();
          resolve(outcome);
        },
      };
      const onDeadline = () => run.end(outcomeAtDeadline(run));
      if (deadline.aborted) return onDeadline();
      deadline.addEventListener("abort", onDeadline, { once: true });
      if (slots.stats().inFlight >= slots.capacity()) this.metrics.modelPressure("slot_wait");
      const atOnce = rules.callsAtOnce ?? slots.capacity();
      const workers = Math.min(atOnce, slots.capacity(), calls.length);
      for (let worker = 0; worker < workers; worker++) void this.#work(run);
      if (workers === 0) endIfAnswered(run);
    });
  }

  /** One worker: the run's next piece, each on a slot of its own, until none is left. */
  async #work(run: SplitRun): Promise<void> {
    const holder: TurnHolder = { held: undefined };
    try {
      while (!run.ended && run.next < run.calls.length) {
        const splitCall = run.calls[run.next++];
        if (splitCall) await this.#answerPiece({ run, splitCall, holder });
      }
    } finally {
      this.turns.letGo(holder);
    }
  }

  /** One piece until it is answered, its tries are used up or the run is over. */
  async #answerPiece({ run, splitCall, holder }: PieceWork): Promise<void> {
    const failures: FailedCall[] = [];
    while (!run.ended) {
      const isRetry = failures.length > 0;
      const outcome = await this.#onSlot({ run, splitCall, isRetry, holder });
      if (run.ended || outcome.kind === "over") return;
      if (!keepsTurn(outcome)) this.turns.letGo(holder);
      if (outcome.kind === "answered") {
        return this.#keep({ run, splitCall, outcome, retried: failures.length > 0 });
      }
      if (outcome.kind === "failed") failures.push(outcome);
      if (outcome.kind === "failed" && outcome.reason === "throttled") run.throttled.add(splitCall);
      await this.#waitOrEnd({ run, outcome, failures });
    }
  }

  /** An answered piece's answers, kept; the run ends once every piece has them. */
  #keep({ run, splitCall, outcome, retried }: Kept): void {
    if (retried) this.metrics.modelPressure("retry_succeeded");
    if (run.span) this.turns.answered({ span: run.span, call: splitCall });
    run.answers.push(...outcome.answers);
    run.callDurationsMs.push(outcome.durationMs);
    endIfAnswered(run);
  }

  /**
   * What an unanswered call leads to: the wait before the next one, or the run's end. A wait
   * for a full model, or for an open breaker, uses up no try. An open breaker ends a run that does
   * not wait for it.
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
    if (outcome.kind === "failed") {
      const throttles = failures.filter(({ reason }) => reason === "throttled").length;
      if (outcome.reason === "throttled") {
        const waitMs = throttleWaitMsOf({
          waits: throttleWaits,
          throttles,
          jitter: Math.random(),
        });
        return this.breakers.waitForRoom({ waitMs, signal: run.over.signal });
      }
      if (failures.length - throttles >= triesPerPiece) run.end(failedRun({ run, failures }));
      return;
    }
    if (outcome.kind === "refused" && waitsForBreaker) {
      run.heldByBreaker++;
      await this.breakers.waitToAsk({ kind: run.rules.context, signal: run.over.signal });
      run.heldByBreaker--;
      return;
    }
    const stopped = outcome.kind === "full" ? "busy" : "breaker_open";
    run.end(failedRun({ run, failures, stopped }));
  }

  /**
   * One try on one slot, waited for in the queue unless the breaker is open or opens meanwhile.
   * Settles as the call does; the slot stays taken for a while after a call our abort rejected, so
   * no slot counts as free what the model may still run.
   */
  #onSlot({
    run,
    splitCall,
    isRetry,
    holder,
  }: PieceWork & { isRetry: boolean }): Promise<CallOutcome> {
    const { context } = run.rules;
    if (this.breakers.isRefusing(context)) return Promise.resolve({ kind: "refused" });
    return new Promise((settle) => {
      const queued = new AbortController();
      const leave = () => queued.abort();
      const stopListening = this.breakers.onOpen({ kind: context, listener: leave });
      run.over.signal.addEventListener("abort", leave, { once: true });
      const left = () => {
        stopListening();
        run.over.signal.removeEventListener("abort", leave);
      };
      const task = async (turn?: Turn) => {
        left();
        // Monotonic, as the single call's: a wall-clock step never makes a duration or hold wrong.
        const startedAt = performance.now();
        const outcome = await this.#call({ run, splitCall, isRetry, startedAt });
        const holdMs = this.#holdMsOf({ run, outcome, ranMs: performance.now() - startedAt });
        // A held slot keeps its turn until the hold ends, so turns and slots stay in step.
        if (holdMs <= 0) this.turns.handOver({ turn, holder });
        settle(outcome);
        if (holdMs > 0) await this.turns.holdSlot({ ms: holdMs, counted: Boolean(run.span) });
      };
      const onSlots = (turn?: Turn) =>
        run.slots.run({ task: () => task(turn), signal: queued.signal });
      const taken = this.turns.inTurn({
        span: run.span,
        signal: queued.signal,
        holder,
        sentNothing: () => !run.ended && !run.dispatched,
        shed: () => run.end(shedOutcome()),
        onSlots,
      });
      taken.catch((error: unknown) => {
        left();
        if (error instanceof QueueFullError) return settle({ kind: "full" });
        settle({ kind: run.ended ? "over" : "refused" });
      });
    });
  }

  /** How much longer a call that ended holds its slot: only one our own abort may have cut. */
  #holdMsOf({
    run,
    outcome,
    ranMs,
  }: {
    run: SplitRun;
    outcome: CallOutcome;
    ranMs: number;
  }): number {
    if (outcome.kind !== "failed") return 0;
    const byCaller = run.deadline.aborted;
    if (!byCaller && outcome.reason !== "timeout") return 0;
    const { cutSlotHoldMs } = run.rules;
    const modelMs = PII_REDACTION_MODEL_ABORTED_SLOT_HOLD_MS - ranMs;
    // A pod that takes one request at a time runs long pieces, and may run this one to its end.
    if (!byCaller || cutSlotHoldMs === null || run.slots === this.oneAtATime) return modelMs;
    return Math.min(cutSlotHoldMs, modelMs);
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
    const { context } = run.rules;
    const admission = this.breakers.admit(context);
    if (admission === "refused") return { kind: "refused" };
    run.dispatched = true;
    run.throttled.delete(splitCall);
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
        context,
        oneAtATime: run.slots === this.oneAtATime,
      });
      this.breakers.settle({ kind: context, admission, unavailable: false });
      if (!answers.every(run.isReadable)) {
        return { kind: "failed", reason: "error", error: new Error("unreadable model answer") };
      }
      return { kind: "answered", answers, durationMs: Math.round(performance.now() - startedAt) };
    } catch (error) {
      const reason = failureOutcomeOf(error);
      // A call the run's own deadline cut says nothing about the model.
      if (run.deadline.aborted) {
        this.breakers.release({ kind: context, admission });
      } else if (reason === "throttled") {
        this.breakers.settleThrottle({ kind: context, admission });
      } else {
        this.breakers.settle({ kind: context, admission, unavailable: reason === "timeout" });
      }
      return { kind: "failed", reason, error };
    }
  }
}

/** Whether the worker keeps its turn: after an answer or a failure tried again at once. */
function keepsTurn(outcome: CallOutcome): boolean {
  return (
    outcome.kind === "answered" || (outcome.kind === "failed" && outcome.reason !== "throttled")
  );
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
 * calls. A throttled piece is held by the full model until it is sent again, whether it waits,
 * queues for a slot or meets the open breaker.
 */
function outcomeAtDeadline(run: SplitRun): SplitOutcome {
  return { kind: "failed", reason: reasonAtDeadline(run), retried: run.retried, atDeadline: true };
}

function reasonAtDeadline({ throttled, heldByBreaker, dispatched }: SplitRun): SplitFailureReason {
  if (throttled.size > 0) return "throttled";
  if (heldByBreaker > 0) return "breaker_open";
  return dispatched ? "timeout" : "busy";
}
