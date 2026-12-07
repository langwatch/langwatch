import {
  MODEL_CALL_RULES,
  type ModelCallContext,
  PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS,
} from "../rules/pii-redaction-model.rules.ts";

/**
 * Whether calls of one context go to the model. Closed: all do; `failures` counts timeouts and
 * throttles since the last answer. Open: none until `until`; then one tries alone, `probing`, and
 * pushes `until` one cool-down on, so a try that never settles cannot skip the model for good.
 */
type ModelBreaker =
  | Readonly<{ kind: "closed"; failures: number }>
  | Readonly<{ kind: "open"; until: number; window: number; probing: boolean }>;

/** How a call was let through: as usual, or as the one try of the cool-down `window` it opened. */
export type BreakerAdmission =
  | Readonly<{ kind: "call" }>
  | Readonly<{ kind: "probe"; window: number }>;

/**
 * The model's breakers, one per call context (ADR-207). Per process, not per organization: the
 * model is one deployment for every organization, so when it is slow it is slow for all of them,
 * and a per-organization breaker would pay the time cap once per organization.
 */
export class PiiRedactionModelBreakersService {
  static create(input: { now: () => number }): PiiRedactionModelBreakersService {
    return new PiiRedactionModelBreakersService(input.now);
  }

  readonly #breakers: Record<ModelCallContext, ModelBreaker> = {
    single: { kind: "closed", failures: 0 },
    split: { kind: "closed", failures: 0 },
  };
  /** Told when a breaker closes or its probe is given back: whoever waits to ask it again. */
  readonly #waiting: Record<ModelCallContext, Set<() => void>> = {
    single: new Set(),
    split: new Set(),
  };
  /** Told when a breaker opens, by context: whoever waits for a slot to call it. */
  readonly #opening: Record<ModelCallContext, Set<() => void>> = {
    single: new Set(),
    split: new Set(),
  };
  #windows = 0;
  private readonly now: () => number;

  private constructor(now: () => number) {
    this.now = now;
  }

  /** Whether a call may go to the model now, and how; `refused` while the breaker is open. */
  admit(kind: ModelCallContext): BreakerAdmission | "refused" {
    const breaker = this.#breakers[kind];
    if (breaker.kind === "closed") return { kind: "call" };
    if (this.isRefusing(kind)) return "refused";
    return { kind: "probe", window: this.#open({ kind, probing: true }) };
  }

  /** Whether a call would be refused now; unlike `admit`, it takes no probe. */
  isRefusing(kind: ModelCallContext): boolean {
    const breaker = this.#breakers[kind];
    return breaker.kind === "open" && this.now() < breaker.until;
  }

  /** Calls `listener` each time the breaker opens, until the function it answers is called. */
  onOpen({ kind, listener }: { kind: ModelCallContext; listener: () => void }): () => void {
    this.#opening[kind].add(listener);
    return () => void this.#opening[kind].delete(listener);
  }

  /**
   * A call its own caller stopped, which says nothing about the model. The try after a cool-down
   * gives its window back, so another call may try at once; a cool-down a failure opened stays.
   */
  release({ kind, admission }: { kind: ModelCallContext; admission: BreakerAdmission }): void {
    const breaker = this.#breakers[kind];
    if (breaker.kind !== "open" || !breaker.probing) return;
    if (!isProbeOf({ admission, window: breaker.window })) return;
    this.#breakers[kind] = { ...breaker, until: this.now(), probing: false };
    this.#wake(kind);
  }

  /**
   * A timeout or a throttle opens the breaker once its context's count is reached. Only the probe
   * of the current window closes it: a call or probe from before it opened says nothing about
   * now. Any other answer to that probe, even a refusal, shows the model is reachable in time.
   */
  settle({
    kind,
    admission,
    unavailable,
  }: {
    kind: ModelCallContext;
    admission: BreakerAdmission;
    unavailable: boolean;
  }): void {
    const breaker = this.#breakers[kind];
    const { failuresToOpen } = MODEL_CALL_RULES[kind];
    const isProbe = breaker.kind === "open" && isProbeOf({ admission, window: breaker.window });
    if (!unavailable) {
      if (isProbe || breaker.kind === "closed") this.#close(kind);
      return;
    }
    if (breaker.kind === "closed" && breaker.failures + 1 < failuresToOpen) {
      this.#breakers[kind] = { kind: "closed", failures: breaker.failures + 1 };
      return;
    }
    // Where a round of calls opens it, the rest of that round must not push the probe back.
    if (breaker.kind === "open" && !isProbe && failuresToOpen > 1) return;
    this.open(kind);
  }

  /** Resolves when a refused call may ask again: closed, released, time up or `signal` aborted. */
  waitToAsk({ kind, signal }: { kind: ModelCallContext; signal: AbortSignal }): Promise<void> {
    const breaker = this.#breakers[kind];
    if (breaker.kind === "closed" || signal.aborted) return Promise.resolve();
    const waiting = this.#waiting[kind];
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        waiting.delete(wake);
        signal.removeEventListener("abort", wake);
        resolve();
      };
      const timer = setTimeout(wake, Math.max(breaker.until - this.now(), 1));
      waiting.add(wake);
      signal.addEventListener("abort", wake, { once: true });
    });
  }

  /**
   * Settles a failed attempt and says how its one retry goes (ADR-207 v6): never after a probe;
   * as the probe of the window a timeout or throttle opened; never when it found the breaker
   * already open, so calls failing together send one retry. Else as a fresh admission.
   */
  settleForRetry({
    kind,
    admission,
    unavailable,
  }: {
    kind: ModelCallContext;
    admission: BreakerAdmission;
    unavailable: boolean;
  }): BreakerAdmission | "refused" {
    if (admission.kind === "probe") {
      this.settle({ kind, admission, unavailable });
      return "refused";
    }
    if (!unavailable) return this.admit(kind);
    if (this.#breakers[kind].kind === "closed") return { kind: "probe", window: this.open(kind) };
    this.settle({ kind, admission, unavailable });
    return "refused";
  }

  #close(kind: ModelCallContext): void {
    this.#breakers[kind] = { kind: "closed", failures: 0 };
    this.#wake(kind);
  }

  #wake(kind: ModelCallContext): void {
    for (const wake of this.#waiting[kind]) wake();
  }

  /** Opens the breaker for one cool-down from now; answers that cool-down's window. */
  open(kind: ModelCallContext): number {
    return this.#open({ kind, probing: false });
  }

  #open({ kind, probing }: { kind: ModelCallContext; probing: boolean }): number {
    const window = ++this.#windows;
    this.#breakers[kind] = {
      kind: "open",
      until: this.now() + PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS,
      window,
      probing,
    };
    for (const opened of this.#opening[kind]) opened();
    return window;
  }
}

/** Whether `admission` is the one try of `window`, not of a cool-down before it. */
function isProbeOf({
  admission,
  window,
}: {
  admission: BreakerAdmission;
  window: number;
}): boolean {
  return admission.kind === "probe" && admission.window === window;
}
