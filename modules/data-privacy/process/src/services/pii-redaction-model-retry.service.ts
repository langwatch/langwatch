import type { ModelCallContext } from "../rules/pii-redaction-model.rules.ts";
import type { PiiAnalysisMetricsOtelService } from "./pii-analysis-metrics-otel.service.ts";
import type {
  BreakerAdmission,
  PiiRedactionModelBreakersService,
} from "./pii-redaction-model-breakers.service.ts";

/**
 * What a failed attempt says about the model: `unavailable` (timeout or throttle), `refusal`
 * (any other model error), `untried` (no slot, nothing sent) or `unblamed` (the caller or an open
 * breaker stopped it, or a full queue cut it after a call went out).
 */
export type AttemptVerdict = "unavailable" | "refusal" | "untried" | "unblamed";

/** One attempt on the model: answered, or failed with what the breaker must hear. */
type ModelAttempt =
  | Readonly<{ kind: "answered" }>
  | Readonly<{ kind: "failed"; verdict: AttemptVerdict }>;

/**
 * How a call went: the last attempt, and on a retry the first one, whose failure names the
 * fallback (a retry after a timeout often ends `busy` on the slots the aborted calls still hold).
 */
export type RetriedAttempt<Attempt extends ModelAttempt> =
  | Readonly<{ result: Attempt; retried: false }>
  | Readonly<{ result: Attempt; retried: true; first: Extract<Attempt, { kind: "failed" }> }>;

/**
 * Every model call, redaction or evaluator, tried once more before it fails (ADR-207 v6): after a
 * timeout, a throttle, a model error or no slot, never after a probe or a caller's stop. A timeout
 * or throttle retries only when it opened the breaker, as that window's probe.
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
   * `attempt` under `admission`, and once more when it failed and may be retried; each attempt's
   * end settles the breaker. Each attempt gets its own admission to recheck before it sends.
   * `mayRetry` is the caller's own say, read only after a failure.
   */
  async once<Attempt extends ModelAttempt>({
    kind,
    admission,
    attempt,
    mayRetry = () => true,
  }: {
    kind: ModelCallContext;
    admission: BreakerAdmission;
    attempt: (admission: BreakerAdmission) => Promise<Attempt>;
    mayRetry?: () => boolean;
  }): Promise<RetriedAttempt<Attempt>> {
    const first = await attempt(admission);
    const next = this.#retryAdmission({ kind, admission, first, mayRetry });
    if (next === "refused" || !isFailed(first)) return { result: first, retried: false };
    this.metrics.modelPressure("retry");
    const second = await attempt(next);
    this.#settle({ kind, admission: next, attempt: second });
    if (second.kind === "answered") this.metrics.modelPressure("retry_succeeded");
    return { result: second, retried: true, first };
  }

  /** Settles the first attempt and answers the retry's admission, or `refused` for none. */
  #retryAdmission({
    kind,
    admission,
    first,
    mayRetry,
  }: {
    kind: ModelCallContext;
    admission: BreakerAdmission;
    first: ModelAttempt;
    mayRetry: () => boolean;
  }): BreakerAdmission | "refused" {
    if (first.kind === "answered" || first.verdict === "unblamed" || !mayRetry()) {
      this.#settle({ kind, admission, attempt: first });
      return "refused";
    }
    // Nothing was sent, but the breaker may have opened while it waited for slots.
    if (first.verdict === "untried") return this.breakers.readmit({ kind, admission });
    const unavailable = first.verdict === "unavailable";
    return this.breakers.settleForRetry({ kind, admission, unavailable });
  }

  /** An answer or a model failure settles the breaker; no slot or a caller's stop says nothing. */
  #settle({
    kind,
    admission,
    attempt,
  }: {
    kind: ModelCallContext;
    admission: BreakerAdmission;
    attempt: ModelAttempt;
  }): void {
    const saysNothing =
      attempt.kind === "failed" && ["untried", "unblamed"].includes(attempt.verdict);
    if (saysNothing) return;
    const unavailable = attempt.kind === "failed" && attempt.verdict === "unavailable";
    this.breakers.settle({ kind, admission, unavailable });
  }
}

function isFailed<Attempt extends ModelAttempt>(
  attempt: Attempt,
): attempt is Extract<Attempt, { kind: "failed" }> {
  return attempt.kind === "failed";
}
