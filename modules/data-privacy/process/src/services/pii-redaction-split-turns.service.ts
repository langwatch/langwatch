import { AcquireAbortedError } from "@langwatch/limiter";

import {
  charactersAheadOf,
  finishesWithin,
  organizationCapOf,
  type QueuedSpan,
  splitCallCharactersOf,
} from "../rules/pii-redaction-split-backlog.rules.ts";
import type { SplitCall } from "../rules/pii-redaction-split.rules.ts";

/** A redaction span on the split slots, its characters left counted down as calls are answered. */
export type SpanTurns = { -readonly [K in keyof QueuedSpan]: QueuedSpan[K] } & {
  readonly organizationId: string;
  /** When its deadline passes, on `performance.now()`'s clock. */
  readonly deadlineAt: number;
};

/** A redaction span's place on the split slots: its organization and the time it has left. */
export type SpanQueue = Readonly<{ organizationId: string; withinMs: number }>;

/** A slot an aborted call still holds, until `until` on `performance.now()`'s clock. */
type SlotHold = Readonly<{ until: number }>;

/**
 * A worker's turn, kept from an answered call until its next call waits for one, so the turn
 * cannot pass to a newer span in between.
 */
export type TurnHolder = { held: (() => void) | undefined };

/** A turn taken for one call: handed to the worker as the call ends, else released unused. */
export type Turn = { release: (() => void) | undefined };

/** A text on the split slots, with its span's turns (none for an evaluator's text), or shed. */
type Admission = Readonly<{ kind: "admitted"; span: SpanTurns | undefined } | { kind: "backlog" }>;

/** A call waiting for its turn at the slots. */
type Waiter = Readonly<{
  span: SpanTurns;
  take: (release: () => void) => void;
  refuse: (error: Error) => void;
}>;

/**
 * The order redaction spans' calls take the split slots in (ADR-207 v14): the oldest span first,
 * whatever its organization, so under too much load only the last spans miss their deadline. A
 * span that cannot finish behind the spans before it goes to Presidio before it costs a call.
 */
export class PiiRedactionSplitTurnsService {
  static create({ slots }: { slots: number }): PiiRedactionSplitTurnsService {
    return new PiiRedactionSplitTurnsService(slots);
  }

  /** Every span admitted and not ended, oldest first. */
  private readonly spans = new Set<SpanTurns>();
  /** Calls waiting, the oldest span's first. */
  private readonly waiting: Waiter[] = [];
  private granted = 0;
  private admitted = 0;
  /** Slots aborted calls still hold: the estimate counts what they keep from the work. */
  private readonly holds = new Set<SlotHold>();
  /** When each organization last sent a span, to cap one while another is about. */
  private readonly lastSeen = new Map<string, number>();
  /** The slots the spans share. */
  private readonly slots: number;

  private constructor(slots: number) {
    this.slots = slots;
  }

  /**
   * A redaction span on the split slots (`queue` given, on those slots), or `backlog` when what
   * waits before it leaves it no time to finish, or its organization holds its share while
   * another was seen within a deadline; none for an evaluator's text.
   */
  admit({
    onSplitSlots,
    queue,
    calls,
  }: {
    onSplitSlots: boolean;
    queue: SpanQueue | undefined;
    calls: readonly SplitCall[];
  }): Admission {
    if (!onSplitSlots || !queue) return { kind: "admitted", span: undefined };
    const { organizationId, withinMs } = queue;
    const characters = calls.reduce((sum, call) => sum + splitCallCharactersOf(call), 0);
    const now = performance.now();
    const span = { organizationId, order: this.admitted, remaining: characters };
    const admissible = { ...span, deadlineAt: now + withinMs };
    const overCap = this.#overCap({ span: admissible, withinMs, now });
    this.lastSeen.set(organizationId, now);
    if (overCap || !this.fits({ span: admissible, withinMs })) return { kind: "backlog" };
    this.admitted++;
    this.spans.add(admissible);
    return { kind: "admitted", span: admissible };
  }

  /**
   * Whether the span would take its organization past 1/N of the backlog, N the organizations
   * that sent a span within a deadline (`withinMs`) of now, its own included; none while alone.
   * An organization's only span is never over: the cap is on its further spans.
   */
  #overCap({ span, withinMs, now }: { span: SpanTurns; withinMs: number; now: number }): boolean {
    let others = 0;
    for (const [organizationId, seenAt] of this.lastSeen) {
      if (now - seenAt > withinMs) this.lastSeen.delete(organizationId);
      else if (organizationId !== span.organizationId) others++;
    }
    if (others === 0) return false;
    let held = span.remaining;
    let holdsOne = false;
    for (const one of this.spans) {
      if (one.organizationId !== span.organizationId) continue;
      held += one.remaining;
      holdsOne = true;
    }
    if (!holdsOne) return false;
    const organizations = others + 1;
    return held > organizationCapOf({ slots: this.slots, deadlineMs: withinMs, organizations });
  }

  /** Whether the span still finishes in `withinMs`, behind the spans it waits for. */
  fits({ span, withinMs }: { span: SpanTurns; withinMs: number }): boolean {
    const characters = charactersAheadOf({ span, queued: this.spans });
    const now = performance.now();
    let heldSlotMs = 0;
    for (const { until } of this.holds) heldSlotMs += Math.max(0, until - now);
    return finishesWithin({ characters, heldSlotMs, slots: this.slots, withinMs });
  }

  /** Waits out an aborted call's hold on a slot; a span's (`counted`) is in the estimate. */
  async holdSlot({ ms, counted }: { ms: number; counted: boolean }): Promise<void> {
    const hold = { until: performance.now() + ms };
    if (counted) this.holds.add(hold);
    try {
      await new Promise((wake) => setTimeout(wake, ms));
    } finally {
      this.holds.delete(hold);
    }
  }

  /** One of the span's calls was answered: its characters are no longer ahead of anyone. */
  answered({ span, call }: { span: SpanTurns; call: SplitCall }): void {
    span.remaining = Math.max(0, span.remaining - splitCallCharactersOf(call));
  }

  /** The span ended: answered, failed or shed. */
  leave(span: SpanTurns | undefined): void {
    if (span) this.spans.delete(span);
  }

  /** Gives up the worker's held turn, if it has one. */
  letGo(holder: TurnHolder): void {
    const { held } = holder;
    holder.held = undefined;
    held?.();
  }

  /** The call's turn to its worker as the call ends, before the worker hears the outcome. */
  handOver({ turn, holder }: { turn: Turn | undefined; holder: TurnHolder }): void {
    if (!turn?.release) return;
    this.letGo(holder);
    holder.held = turn.release;
    turn.release = undefined;
  }

  /**
   * `onSlots` at once for an evaluator's text, or once the span's turn comes, the turn handed to
   * its call. A span that sent nothing yet is shed then if the spans before it took longer than
   * estimated and no longer leave it time; one that sent a call runs on to its deadline.
   */
  async inTurn({
    span,
    signal,
    holder,
    sentNothing,
    shed,
    onSlots,
  }: {
    span: SpanTurns | undefined;
    signal: AbortSignal;
    holder: TurnHolder;
    sentNothing: () => boolean;
    shed: () => void;
    onSlots: (turn?: Turn) => Promise<void>;
  }): Promise<void> {
    if (!span) return onSlots();
    const turn = await this.#take({ span, signal, holder });
    try {
      const withinMs = span.deadlineAt - performance.now();
      const fits = !sentNothing() || this.fits({ span, withinMs });
      if (!fits) shed();
      // A shed or ended span's call is refused its slot, as its run's end aborted `signal`.
      await onSlots(turn);
    } finally {
      // A turn the call never took, as it was shed, ended or refused a slot.
      turn.release?.();
    }
  }

  /** The span's next turn; the worker's last one passes on only once this one waits. */
  async #take({
    span,
    signal,
    holder,
  }: {
    span: SpanTurns;
    signal: AbortSignal;
    holder: TurnHolder;
  }): Promise<Turn> {
    const taking = this.#turn({ span, signal });
    this.letGo(holder);
    return { release: await taking };
  }

  /** Waits for the span's turn; resolves with its release. */
  #turn({ span, signal }: { span: SpanTurns; signal: AbortSignal }): Promise<() => void> {
    if (signal.aborted) return Promise.reject(new AcquireAbortedError());
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        span,
        take: (release) => {
          signal.removeEventListener("abort", onAbort);
          resolve(release);
        },
        refuse: reject,
      };
      const onAbort = () => {
        if (!this.#remove(waiter)) return;
        waiter.refuse(new AcquireAbortedError());
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.#enqueue(waiter);
      this.#pump();
    });
  }

  /** Behind the older spans' calls, ahead of the newer ones'. */
  #enqueue(waiter: Waiter): void {
    const at = this.waiting.findIndex((other) => other.span.order > waiter.span.order);
    this.waiting.splice(at === -1 ? this.waiting.length : at, 0, waiter);
  }

  #remove(waiter: Waiter): boolean {
    const at = this.waiting.indexOf(waiter);
    if (at === -1) return false;
    this.waiting.splice(at, 1);
    return true;
  }

  /** Gives free turns out, the oldest span's call first. */
  #pump(): void {
    while (this.granted < this.slots) {
      const waiter = this.waiting.shift();
      if (!waiter) return;
      this.granted++;
      let released = false;
      waiter.take(() => {
        if (released) return;
        released = true;
        this.granted--;
        this.#pump();
      });
    }
  }
}
