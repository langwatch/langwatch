import {
  type ModelCallContext,
  PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS,
} from "../rules/pii-redaction-model.rules.ts";

/**
 * Whether this process sends calls of one context to the model. Closed: every call tries it.
 * Open: none does until `until`; the first call after that tries it alone and pushes `until` one
 * cool-down on, so a try that never settles cannot keep the model skipped for good.
 */
type ModelBreaker =
  | Readonly<{ kind: "closed" }>
  | Readonly<{ kind: "open"; until: number; window: number }>;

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
    single: { kind: "closed" },
    split: { kind: "closed" },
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
    if (this.now() < breaker.until) return "refused";
    return { kind: "probe", window: this.open(kind) };
  }

  /**
   * A timeout or a throttle opens the breaker, whichever call saw it. Only the probe of the
   * current window closes it: a call or probe from before it opened says nothing about now. Any
   * other answer to that probe, even a refusal, shows the model is reachable in time.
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
    if (unavailable) {
      this.open(kind);
      return;
    }
    const breaker = this.#breakers[kind];
    if (
      admission.kind === "probe" &&
      breaker.kind === "open" &&
      breaker.window === admission.window
    ) {
      this.#breakers[kind] = { kind: "closed" };
    }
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

  /**
   * Whether a call let through earlier may still send now: always while closed; while open, only
   * the probe of the current window. Asked before each call a split run sends, so a running span
   * stops as `breaker_open` once another span opens the breaker (ADR-207 v6).
   */
  stillAdmits({
    kind,
    admission,
  }: {
    kind: ModelCallContext;
    admission: BreakerAdmission;
  }): boolean {
    const breaker = this.#breakers[kind];
    if (breaker.kind === "closed") return true;
    return admission.kind === "probe" && admission.window === breaker.window;
  }

  /** An unused admission as it stands now: kept while it still admits, else asked afresh. */
  readmit({
    kind,
    admission,
  }: {
    kind: ModelCallContext;
    admission: BreakerAdmission;
  }): BreakerAdmission | "refused" {
    return this.stillAdmits({ kind, admission }) ? admission : this.admit(kind);
  }

  /** Opens the breaker for one cool-down from now; answers that cool-down's window. */
  open(kind: ModelCallContext): number {
    const window = ++this.#windows;
    this.#breakers[kind] = {
      kind: "open",
      until: this.now() + PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS,
      window,
    };
    return window;
  }
}
