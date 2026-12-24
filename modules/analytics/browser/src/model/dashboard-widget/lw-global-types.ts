/**
 * Monaco IntelliSense for the widget editor's `LW` global; never runs. The real object
 * is the contract's `chart-frame-shim-source.ts`, and a unit test fails when it adds
 * a member not declared here.
 */

export const LW_GLOBAL_DTS = `
/** Epoch-millisecond window the dashboard's time picker currently covers. */
interface LwTimeWindow {
  readonly start: number;
  readonly end: number;
}

type LwTheme = "light" | "dark";

/**
 * \`LW.palette\`: the eight ordered series colours (CSS colour strings) for \`mode\`.
 * \`series[0]\` is the first hue.
 */
interface LwPalette {
  readonly mode: LwTheme;
  readonly series: readonly [
    string, string, string, string, string, string, string, string,
  ];
}

/** \`LW.chartStyle\`: shape metrics in px, and the greys a chart draws with. */
interface LwChartStyle {
  /** Corner radius for bar ends, in px. */
  readonly barCornerRadius: number;
  /** Marker diameter for points, in px. */
  readonly dotSize: number;
  /** Background bar behind a bar or gauge. */
  readonly track: string;
  /** Axis labels and tick text. */
  readonly axis: string;
  /** Gridlines. */
  readonly grid: string;
}

/**
 * Host-supplied, read-only snapshot of the dashboard's own state —
 * everything a widget did NOT author itself. Set synchronously before
 * author code's first line runs; updates in place on
 * \`LW.onDashboardContextChange\` (or live via \`LW.useDashboardContext\`) —
 * read it fresh each time rather than caching it.
 *
 * \`widgetId\`/\`dashboardId\`/\`projectId\`/\`widgetName\` are optional: not
 * every host (e.g. the playground preview) can supply them.
 */
interface LwDashboardContext {
  /**
   * The host's resolved colour map: design tokens such as \`fg\`, \`fg.subtle\`, \`bg.card\` and
   * \`border.card\`, as CSS colour strings for the current theme. Read these, not hex.
   */
  readonly colors: Readonly<Record<string, string>>;
  readonly timeWindow: LwTimeWindow;
  readonly granularitySeconds: number;
  /**
   * The reader's IANA zone, e.g. "America/Sao_Paulo"; "UTC" when the browser
   * names none. A query declaring \`{dashboard_context_timezone:String}\` is
   * bound to the same zone.
   */
  readonly timezone?: string;
  /**
   * True when one of the widget's queries declares
   * \`{dashboard_context_timezone:String}\`; the charts library labels on
   * \`timezone\` only then, and on UTC otherwise.
   */
  readonly isTimezoneBound?: boolean;
  readonly theme: LwTheme;
  readonly widgetId?: string;
  readonly dashboardId?: string;
  readonly projectId?: string;
  readonly widgetName?: string;
  /**
   * When the dashboard last refreshed on its schedule (epoch ms), absent
   * before the first refresh. Every scheduled refresh changes it, so a
   * widget on \`useChartQuery\` re-runs its queries without doing anything.
   */
  readonly refreshedAt?: number;
  /**
   * Whether the reader may ask Langy from this chart. Only when it is true
   * should a bar, point or legend entry call \`LW.askLangy\` and look clickable.
   */
  readonly canAskLangy?: boolean;
}

/** A bound value for one of a query's declared parameters. */
type LwQueryParamValue = string | number | boolean;

/**
 * The widget's author-declared parameters and their current values (today,
 * always their declared defaults — there is no dashboard-side UI to
 * override them yet).
 */
type LwParams = Readonly<Record<string, LwQueryParamValue>>;

interface LwQueryColumn {
  readonly name: string;
  readonly type: string;
}

/**
 * Row shape per declared query name. Empty here; each widget's editor merges
 * the columns of the query's last run into it (see the generated row types).
 */
interface LwQueryRowMap {}

/** The row a query named \`N\` yields: its last-run columns, else an unknown record. */
type LwRow<N extends string> = N extends keyof LwQueryRowMap
  ? LwQueryRowMap[N]
  : Record<string, unknown>;

/** One nullable field the query reads, and how many of the counted rows carry it. */
interface LwCompletenessField {
  readonly field: string;
  /** Plain words for it, e.g. "total cost". */
  readonly label: string;
  readonly present: number;
}

/** One bucket of the window: its UTC start as an ISO instant, and the rows that fell in it. */
interface LwCompletenessBucket {
  readonly start: string;
  readonly n: number;
}

/**
 * How much of the data a query reads is present, so missing never shows as zero.
 * - \`complete\`: every field present on every row.
 * - \`partial\`: a field or a price is missing on some rows; say so in the hover.
 * - \`missing\`: a field the query needs is on no row; show the setup step.
 * - \`no_traffic\`: no rows in the window at all; say "No traces in this period".
 */
interface LwQueryCompleteness {
  readonly state: "complete" | "partial" | "missing" | "no_traffic";
  /** What \`total\` counts: "traces", "spans", "evaluations". */
  readonly unit: string;
  readonly total: number;
  readonly fields: readonly LwCompletenessField[];
  /**
   * Only when the query follows the board granularity: EVERY bucket in the window, empty
   * ones with \`n\` 0. Draw an empty bucket as a gap for a rate, average or percentile.
   */
  readonly buckets?: readonly LwCompletenessBucket[];
  /**
   * Only when the query reads cost: rows with at least one unpriced span, and their models.
   * A cost total with unpriced rows is a lower bound ("$830+"): ask \`isLowerBound\` from
   * "@langwatch/charts".
   */
  readonly unpriced?: { readonly count: number; readonly models: readonly string[] };
}

/** What a resolved \`LW.query(...)\` (and \`useChartQuery\`'s \`data\`) carries. */
interface LwQueryResult<Row = Record<string, unknown>> {
  readonly columns: readonly LwQueryColumn[];
  readonly rows: readonly Row[];
  readonly statistics: Record<string, unknown>;
  readonly diagnostics: readonly Record<string, unknown>[];
  readonly followsTimeWindow: boolean;
  readonly followsGranularity: boolean;
  readonly granularitySeconds?: number;
  readonly coarsenedFromSeconds?: number;
  /** What the rows are missing; absent when the server could not tell (no time window). */
  readonly completeness?: LwQueryCompleteness;
}

/** What a rejected \`LW.query(...)\` throws as (and \`useChartQuery\`'s \`error\`). */
interface LwQueryError extends Error {
  readonly code?: string;
  readonly title?: string;
  /** Set when the host expects the same request to succeed shortly. */
  readonly retryable?: boolean;
}

/** The four \`console\`/error origins the frame forwards to the parent for logging. */
type LwLogSource = "console" | "error" | "unhandledrejection" | "lw.error";

/** Route keys \`LW.navigate\` accepts — an allowlist the host resolves to a real URL. */
type LwNavigableTarget =
  | "traces"
  | "trace"
  | "scenarios"
  | "onlineEvaluations"
  | "annotations"
  | "gatewayVirtualKeys"
  | "codingSessions"
  | "modelCosts"
  | "metadataDocs";

/** Return shape of \`LW.useChartQuery\`, matching TanStack Query's \`useQuery\` naming. */
interface LwChartQueryState<Row = Record<string, unknown>> {
  /** \`result.rows\` once loaded, else \`null\`. */
  readonly data: readonly Row[] | null;
  /**
   * \`result.completeness\` with those rows, else \`null\`. A failed refetch keeps the last
   * good one with its rows. Read it before drawing a zero: an empty bucket or an absent field
   * is a gap, never 0.
   */
  readonly completeness: LwQueryCompleteness | null;
  /** True only on the first load (no data yet), not on background refetches. */
  readonly isLoading: boolean;
  /** True for the initial load AND every refetch (dashboard context change, manual \`refetch()\`). */
  readonly isFetching: boolean;
  /** True only when there is nothing to show: the query failed and never had data. */
  readonly isError: boolean;
  readonly error: LwQueryError | null;
  /** True when the latest refetch failed and \`data\` still holds the previous rows. */
  readonly isRefetchError: boolean;
  readonly refetchError: LwQueryError | null;
  readonly status: "pending" | "success" | "error";
  /** Re-runs the query on demand, e.g. from a "Retry" button. */
  readonly refetch: () => void;
}

/**
 * The API a dashboard widget's code runs against, injected as \`window.LW\`.
 *
 * Split in two by who supplies the value: \`dashboardContext\` is host-owned
 * (time window, granularity, theme, ids) and changes when the dashboard
 * itself changes; \`params\` is the widget's own author-declared parameters,
 * unrelated to the dashboard's state.
 */
interface LwApi {
  /** The dashboard's current context. See {@link LwDashboardContext}. */
  readonly dashboardContext: LwDashboardContext;

  /** The widget's current author-declared parameter values. */
  readonly params: LwParams;

  /** The dashboard's current color theme, fixed for the frame's lifetime. */
  readonly theme: LwTheme;

  /**
   * The chart series colours, in order, for the current mode. Use these instead of
   * hard-coded hex so a chart reads in light and dark. Series one is the first hue.
   */
  readonly palette: LwPalette;

  /**
   * The chart style set for the current mode: bar corner radius, marker size, and the
   * track, axis and grid greys. Read it beside \`LW.palette\`.
   */
  readonly chartStyle: LwChartStyle;

  /**
   * Reads a time from a query row as a \`Date\`: a ClickHouse
   * \`"YYYY-MM-DD hh:mm:ss"\` (UTC), an ISO string, epoch milliseconds or a Date; anything else is read as text.
   */
  parseTime: (value: unknown) => Date;

  /**
   * Writes a time on the reader's clock (\`LW.dashboardContext.timezone\`),
   * e.g. "Nov 25, 4:00 PM". Defaults to day and hour below a one-day grain and
   * to the day at a day or week grain; \`options\` replaces them
   * (\`Intl.DateTimeFormat\` options; the zone stays the reader's unless they name one).
   * A label that shows only a day is written in UTC when no query declares
   * \`{dashboard_context_timezone:String}\`: those days start at UTC midnight.
   */
  formatTime: (value: unknown, options?: Intl.DateTimeFormatOptions) => string;

  /**
   * Runs one of the widget's declared queries by name, forwarding the given
   * bind values. SQL never runs in the frame — only \`queryName\` and \`params\`
   * cross the bridge. Reject with an \`LwQueryError\`.
   *
   * Prefer \`useChartQuery\` in React widget code — it wraps this promise with
   * loading/error state and automatic refetch on dashboard context changes.
   *
   * Reserved parameter names (\`dashboard_context_period_start\`,
   * \`dashboard_context_period_end\`, \`dashboard_context_granularity_seconds\`,
   * \`dashboard_context_timezone\`) are bound automatically from
   * \`LW.dashboardContext\` and should not be passed here.
   */
  query: <N extends string>(
    queryName: N,
    params?: Readonly<Record<string, LwQueryParamValue>>,
  ) => Promise<LwQueryResult<LwRow<N>>>;

  /**
   * The recommended way to fetch: wraps \`LW.query\` in a React hook with the
   * same shape as TanStack Query's \`useQuery\` (data, isLoading, isFetching,
   * isError, error, status, refetch). Refetches automatically whenever the
   * dashboard context (time window, granularity) changes, via
   * \`LW.onDashboardContextChange\` — a widget using this hook stays live
   * without touching that API directly.
   */
  useChartQuery: <N extends string>(
    queryName: N,
    params?: Readonly<Record<string, LwQueryParamValue>>,
  ) => LwChartQueryState<LwRow<N>>;

  /**
   * Requests the frame's iframe be resized to \`px\` (clamped to the host's
   * min/max). Call after layout settles, e.g. once a chart's content is known.
   */
  setHeight: (px: number) => void;

  /**
   * Subscribes to dashboard context changes (time window, granularity).
   * Returns an unsubscribe function — call it on cleanup (e.g. a React
   * effect's return) to avoid leaking a listener per mount. Prefer
   * \`useDashboardContext\` in React widget code.
   */
  onDashboardContextChange: (
    callback: (dashboardContext: LwDashboardContext) => void,
  ) => () => void;

  /**
   * React hook returning the live \`LW.dashboardContext\`, re-rendering
   * whenever the host pushes an update.
   */
  useDashboardContext: () => LwDashboardContext;

  /**
   * React hook returning \`LW.params\` — the widget's author-declared parameter
   * values. A snapshot fixed for the frame's lifetime (there is no params-change
   * message), so it does not re-render on change.
   */
  useParams: () => LwParams;

  /** Reports an error to the parent's console/telemetry without throwing. */
  error: (err: unknown) => void;

  /**
   * Navigates the host to an allowlisted target (e.g. a trace list or a
   * single trace), passing along \`params\` the host uses to build the URL.
   * Fire-and-forget — does not return a value.
   */
  navigate: (
    target: LwNavigableTarget,
    params?: Readonly<Record<string, unknown>>,
  ) => void;

  /**
   * Opens Langy with a draft about a clicked mark: \`kind\` says what it is
   * ("day", "model", "topic"), \`label\` the value as shown, \`value\` the raw
   * value, \`at\` the ISO start of the bucket and \`series\` the series under
   * the pointer. Fire-and-forget; dropped unless \`LW.dashboardContext.canAskLangy\`.
   */
  askLangy: (subject: {
    kind?: string;
    label: string;
    value?: string;
    at?: string;
    series?: string;
  }) => void;

  /**
   * Tells the host whether the problem this widget watches for is on the card
   * now. Call it on every render; only a change is sent. The card shows its
   * Investigate and Propose a fix buttons only while \`problem\` is true.
   */
  signal: (state: { problem: boolean }) => void;
}

declare const LW: LwApi;

interface Window {
  readonly LW: LwApi;
}
`;
