/**
 * The fetch policy behind `LW.useChartQuery`: a failed refetch keeps the last
 * good rows, a retryable failure is retried with backoff and jitter. Each
 * function is SELF-CONTAINED and in plain syntax: the shim embeds `.toString()`.
 */

/**
 * What the hook renders from. `refetchError` is a failed refresh over kept data; `completeness`
 * is the server's report on what the rows are missing, kept and dropped together with them.
 */
export interface ChartQueryState {
  status: "pending" | "success" | "error";
  data: unknown;
  completeness: unknown;
  error: unknown;
  refetchError: unknown;
  isFetching: boolean;
}

export type ChartQueryEvent =
  | { type: "fetching" }
  | { type: "earlier"; rows: unknown; completeness: unknown }
  | { type: "rows"; rows: unknown; completeness: unknown }
  | { type: "failed"; error: unknown };

/**
 * The next state. A failure over rows already loaded keeps them and their
 * `success` status, reporting itself as `refetchError`; only a query that
 * never had data becomes an `error`. Earlier rows are drawn as loaded, still fetching.
 */
export function reduceChartQueryState({
  previous,
  event,
}: {
  previous: ChartQueryState;
  event: ChartQueryEvent;
}): ChartQueryState {
  if (event.type === "fetching") return Object.assign({}, previous, { isFetching: true });
  if (event.type === "rows" || event.type === "earlier") {
    return {
      status: "success",
      data: event.rows,
      completeness: event.completeness,
      error: null,
      refetchError: null,
      isFetching: event.type === "earlier",
    };
  }
  if (previous.status === "success") {
    return Object.assign({}, previous, { refetchError: event.error, isFetching: false });
  }
  return {
    status: "error",
    data: null,
    completeness: null,
    error: event.error,
    refetchError: null,
    isFetching: false,
  };
}

export type ChartQueryRetryPlan = { retry: true; delayMs: number } | { retry: false };

/**
 * Whether to try again, and after how long: only a rejection marked retryable,
 * at most `maxRetries` times. Half the exponential ceiling plus jitter, so widgets
 * refused together do not return together.
 */
export function planChartQueryRetry({
  rejection,
  retriesUsed,
  maxRetries,
  random,
}: {
  rejection: unknown;
  retriesUsed: number;
  /** CHART_QUERY_MAX_RETRIES; passed in because the shim embeds this function's source. */
  maxRetries: number;
  /** Uniform in [0, 1). */
  random: () => number;
}): ChartQueryRetryPlan {
  const retryable =
    typeof rejection === "object" &&
    rejection !== null &&
    (rejection as { retryable?: unknown }).retryable === true;
  if (!retryable || retriesUsed >= maxRetries) return { retry: false };
  const ceiling = Math.min(5000, 400 * Math.pow(2, retriesUsed));
  return { retry: true, delayMs: Math.round(ceiling * (0.5 + random() * 0.5)) };
}

/** What a query answers with, as far as the runner reads it. */
export interface ChartQueryAnswer {
  rows: unknown;
  completeness?: unknown;
}

export interface ChartQueryRunnerOptions {
  /** One attempt at the query; `onEarlier` takes an earlier answer, null once rows are loaded. */
  query: (onEarlier: ((earlier: ChartQueryAnswer) => void) | null) => Promise<ChartQueryAnswer>;
  emit: (event: ChartQueryEvent) => void;
  /** Shapes a rejection into what the widget reads as an error. */
  toError: (rejection: unknown) => unknown;
  planRetry: (args: { rejection: unknown; retriesUsed: number }) => ChartQueryRetryPlan;
  setTimer: (callback: () => void, delayMs: number) => unknown;
  clearTimer: (timer: unknown) => void;
}

export interface ChartQueryRunner {
  /** Starts a fetch; one already under way (or waiting to retry) is superseded. */
  run: () => void;
  /** Drops everything in flight; nothing is emitted afterwards. */
  cancel: () => void;
}

export function createChartQueryRunner(options: ChartQueryRunnerOptions): ChartQueryRunner {
  let generation = 0;
  let timer: unknown = null;
  let hasRows = false;

  const supersede = (): void => {
    generation += 1;
    if (timer !== null) options.clearTimer(timer);
    timer = null;
  };

  const load = ({
    mine,
    type,
    answer,
  }: {
    mine: number;
    type: "earlier" | "rows";
    answer: ChartQueryAnswer;
  }): void => {
    if (mine !== generation) return;
    hasRows = true;
    // Absent (a failed or unwindowed run) reads as null, the same as before any load.
    const completeness = answer.completeness === undefined ? null : answer.completeness;
    options.emit({ type: type, rows: answer.rows, completeness: completeness });
  };

  const attempt = (mine: number, retriesUsed: number): Promise<void> => {
    const onEarlier = (earlier: ChartQueryAnswer): void =>
      load({ mine: mine, type: "earlier", answer: earlier });
    return options.query(hasRows ? null : onEarlier).then(
      (result) => load({ mine: mine, type: "rows", answer: result }),
      (rejection: unknown) => {
        if (mine !== generation) return;
        const plan = options.planRetry({ rejection: rejection, retriesUsed: retriesUsed });
        if (!plan.retry) {
          options.emit({ type: "failed", error: options.toError(rejection) });
          return;
        }
        // A superseded wait is cleared, so this only fires for the live fetch.
        timer = options.setTimer(() => {
          timer = null;
          void attempt(mine, retriesUsed + 1);
        }, plan.delayMs);
      },
    );
  };

  return {
    run: () => {
      supersede();
      options.emit({ type: "fetching" });
      void attempt(generation, 0);
    },
    cancel: supersede,
  };
}
