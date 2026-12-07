import {
  type AttemptVerdict,
  type ModelCallContext,
  type SingleCallRules,
  type SingleThrottleWaits,
  throttleWaitMsOf,
} from "../rules/pii-redaction-model.rules.ts";
import type { PiiAnalysisMetricsOtelService } from "./pii-analysis-metrics-otel.service.ts";
import type {
  BreakerAdmission,
  PiiRedactionModelBreakersService,
} from "./pii-redaction-model-breakers.service.ts";

/** One attempt on the model: answered, or failed with what the breaker must hear. */
type ModelAttempt =
  | Readonly<{ kind: "answered" }>
  | Readonly<{ kind: "failed"; verdict: AttemptVerdict }>;

/**
 * How a call went: the last attempt, and when it was sent again the first one, whose failure names
 * the fallback.
 */
export type RetriedAttempt<Attempt extends ModelAttempt> =
  | Readonly<{ result: Attempt; retried: false }>
  | Readonly<{ result: Attempt; retried: true; first: Extract<Attempt, { kind: "failed" }> }>;

/** One call as it is sent again: what it may still do, and how it was last let through. */
type RunningCall = {
  readonly kind: ModelCallContext;
  readonly rules: SingleCallRules;
  readonly mayRetry: () => boolean;
  admission: BreakerAdmission;
  retriesLeft: number;
  throttles: number;
  waitedMs: number;
};

/**
 * A short text's one call and its further tries (ADR-207 decision 15). A timeout or a refusal is
 * retried once, never after a probe or a caller's stop; a timeout only when it opened the breaker,
 * as its probe. A throttle never opens it: the call is sent again as its caller's rules say.
 */
export class PiiRedactionModelRetryService {
  static create(input: {
    breakers: PiiRedactionModelBreakersService;
    metrics: Pick<PiiAnalysisMetricsOtelService, "modelPressure">;
  }): PiiRedactionModelRetryService {
    return new PiiRedactionModelRetryService(input.breakers, input.metrics);
  }

  private constructor(
    private readonly breakers: PiiRedactionModelBreakersService,
    private readonly metrics: Pick<PiiAnalysisMetricsOtelService, "modelPressure">,
  ) {}

  /**
   * `attempt` under `admission`, and again while it failed and may be sent again; each attempt's
   * end settles the breaker. `mayRetry` is the caller's own say, read only after a failure.
   */
  async run<Attempt extends ModelAttempt>({
    kind,
    admission,
    rules,
    attempt,
    mayRetry = () => true,
  }: {
    kind: ModelCallContext;
    admission: BreakerAdmission;
    rules: SingleCallRules;
    attempt: () => Promise<Attempt>;
    mayRetry?: () => boolean;
  }): Promise<RetriedAttempt<Attempt>> {
    const call: RunningCall = {
      kind,
      rules,
      mayRetry,
      admission,
      retriesLeft: 1,
      throttles: 0,
      waitedMs: 0,
    };
    let result = await attempt();
    let first: Extract<Attempt, { kind: "failed" }> | undefined;
    while (isFailed(result)) {
      const next = await this.#nextAdmission({ call, verdict: result.verdict });
      if (next === "refused") break;
      first ??= result;
      call.admission = next;
      this.metrics.modelPressure("retry");
      result = await attempt();
    }
    if (!isFailed(result)) {
      this.breakers.settle({ kind, admission: call.admission, unavailable: false });
      if (first) this.metrics.modelPressure("retry_succeeded");
    }
    return first ? { result, retried: true, first } : { result, retried: false };
  }

  /** Settles a failed attempt and answers how the next one goes, or `refused` for none. */
  async #nextAdmission({
    call,
    verdict,
  }: {
    call: RunningCall;
    verdict: AttemptVerdict;
  }): Promise<BreakerAdmission | "refused"> {
    const { kind, admission } = call;
    if (verdict === "throttled") return this.#afterThrottle(call);
    // Stopped by its caller: it blames nothing and only gives a probe back.
    if (verdict === "unblamed") {
      this.breakers.release({ kind, admission });
      return "refused";
    }
    const unavailable = verdict === "unavailable";
    if (verdict === "late" || !takeRetry(call)) {
      this.breakers.settle({ kind, admission, unavailable });
      return "refused";
    }
    return this.breakers.settleForRetry({ kind, admission, unavailable });
  }

  /**
   * A full model has not shown it answers in time, nor that it is down: a probe is given back
   * before the wait, so other calls may try meanwhile, and the breaker is asked again after it.
   */
  async #afterThrottle(call: RunningCall): Promise<BreakerAdmission | "refused"> {
    const { kind, admission } = call;
    const { throttleWaits } = call.rules;
    this.breakers.release({ kind, admission });
    if (throttleWaits === null) {
      if (!takeRetry(call)) return "refused";
    } else {
      const waitMs = takeThrottleWait({ call, waits: throttleWaits });
      if (waitMs === 0) return "refused";
      await new Promise((wake) => setTimeout(wake, waitMs));
    }
    return this.breakers.admitAgain({ kind, admission });
  }
}

/** Whether the call may use its one retry now, which is then spent. */
function takeRetry(call: RunningCall): boolean {
  if (call.retriesLeft === 0 || !call.mayRetry()) return false;
  call.retriesLeft--;
  return true;
}

/** The call's next throttle wait, cut to what is left of its total; 0 once that is used up. */
function takeThrottleWait({
  call,
  waits,
}: {
  call: RunningCall;
  waits: SingleThrottleWaits;
}): number {
  const wait = throttleWaitMsOf({ waits, throttles: ++call.throttles, jitter: Math.random() });
  const waitMs = Math.min(Math.round(wait), waits.totalMs - call.waitedMs);
  call.waitedMs += waitMs;
  return waitMs;
}

function isFailed<Attempt extends ModelAttempt>(
  attempt: Attempt,
): attempt is Extract<Attempt, { kind: "failed" }> {
  return attempt.kind === "failed";
}
