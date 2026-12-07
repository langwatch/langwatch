import type { ModelCallContext } from "../rules/pii-redaction-model.rules.ts";
import type { PiiAnalysisMetricsOtelService } from "./pii-analysis-metrics-otel.service.ts";
import type {
  BreakerAdmission,
  PiiRedactionModelBreakersService,
} from "./pii-redaction-model-breakers.service.ts";

/**
 * What a failed attempt says about the model: `unavailable` (timeout or throttle), `refusal`
 * (any other model error), `late` (it answered after the caller's deadline, so it is healthy) or
 * `unblamed` (the caller stopped it before it answered).
 */
export type AttemptVerdict = "unavailable" | "refusal" | "late" | "unblamed";

/** One attempt on the model: answered, or failed with what the breaker must hear. */
type ModelAttempt =
  | Readonly<{ kind: "answered" }>
  | Readonly<{ kind: "failed"; verdict: AttemptVerdict }>;

/**
 * How a call went: the last attempt, and on a retry the first one, whose failure names the
 * fallback.
 */
export type RetriedAttempt<Attempt extends ModelAttempt> =
  | Readonly<{ result: Attempt; retried: false }>
  | Readonly<{ result: Attempt; retried: true; first: Extract<Attempt, { kind: "failed" }> }>;

/**
 * A short text's one call, redaction or evaluator, tried once more before it fails (ADR-207 v6):
 * after a timeout, a throttle or a model error, never after a probe or a caller's stop. A timeout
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
   * end settles the breaker. `mayRetry` is the caller's own say, read only after a failure.
   */
  async once<Attempt extends ModelAttempt>({
    kind,
    admission,
    attempt,
    mayRetry = () => true,
  }: {
    kind: ModelCallContext;
    admission: BreakerAdmission;
    attempt: () => Promise<Attempt>;
    mayRetry?: () => boolean;
  }): Promise<RetriedAttempt<Attempt>> {
    const first = await attempt();
    const next = this.#retryAdmission({ kind, admission, first, mayRetry });
    if (next === "refused" || !isFailed(first)) return { result: first, retried: false };
    this.metrics.modelPressure("retry");
    const second = await attempt();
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
    if (first.kind === "answered" || isPastDeadline(first.verdict) || !mayRetry()) {
      this.#settle({ kind, admission, attempt: first });
      return "refused";
    }
    const unavailable = first.verdict === "unavailable";
    return this.breakers.settleForRetry({ kind, admission, unavailable });
  }

  /**
   * An answer, a late one included, or a model failure settles the breaker; a caller's stop only
   * gives a probe back.
   */
  #settle({
    kind,
    admission,
    attempt,
  }: {
    kind: ModelCallContext;
    admission: BreakerAdmission;
    attempt: ModelAttempt;
  }): void {
    if (attempt.kind === "failed" && attempt.verdict === "unblamed") {
      this.breakers.release({ kind, admission });
      return;
    }
    const unavailable = attempt.kind === "failed" && attempt.verdict === "unavailable";
    this.breakers.settle({ kind, admission, unavailable });
  }
}

/** Whether the caller no longer waits, so there is no second try. */
function isPastDeadline(verdict: AttemptVerdict): boolean {
  return verdict === "late" || verdict === "unblamed";
}

function isFailed<Attempt extends ModelAttempt>(
  attempt: Attempt,
): attempt is Extract<Attempt, { kind: "failed" }> {
  return attempt.kind === "failed";
}
