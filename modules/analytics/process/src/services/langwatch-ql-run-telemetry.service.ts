/**
 * Counts every LangWatchQL run by caller, outcome and target (the ClickHouse it ran on), records
 * its time and rows read, and logs a refused or failed one at its fault's level. No label is a
 * project, organisation, dashboard or placed widget id (a stock widget's is), so series stay few.
 * @see modules/dashboard/specs/dashboards-telemetry.feature
 */

import {
  LWQL_TELEMETRY_CALLERS,
  type LangWatchQLRunTelemetry,
  type QueryMemoryExceededError,
} from "@langwatch/analytics-contract";
import { HandledError } from "@langwatch/handled-error";
import { createLogger } from "@langwatch/observability";
import {
  counter,
  histogram,
  type CounterHandle,
  type HistogramHandle,
} from "@langwatch/observability/metrics";

import {
  type LangWatchQLTarget,
  LWQL_TARGETS,
} from "../repositories/langwatch-ql-executor.repository.ts";
import {
  langWatchQLFailureLevel,
  langWatchQLFailureOutcome,
  langWatchQLFailureReads,
  langWatchQLTelemetryCaller,
  langWatchQLTelemetryFields,
  langWatchQLWidgetFailureLabels,
  LWQL_CUSTOM_WIDGET_TEMPLATE,
  LWQL_STOCK_WIDGET_IDS,
  LWQL_UNNAMED_CALLER,
  type LangWatchQLRunOutcome,
} from "../rules/langwatch-ql-run-telemetry.rules.ts";

const logger = createLogger("langwatch:analytics:lwql");

/**
 * The outcome a run over its memory limit is counted under: the alert reads its series. A 0 series
 * must carry every label a run's does, or the first hit starts a new series and shows no increase.
 */
const MEMORY_LIMIT_OUTCOME: QueryMemoryExceededError["code"] = "query_memory_exceeded";

/** The LangWatchQL run counter, histograms and failure log line; one instance per app. */
export class LangWatchQLRunTelemetryService {
  /** Declares the four instruments; each caller's and stock widget's memory-limit series is 0. */
  static create({ queryHashKey }: { queryHashKey: Uint8Array }): LangWatchQLRunTelemetryService {
    return new LangWatchQLRunTelemetryService({
      queryHashKey,
      runs: counter({
        name: "lwql_queries_total",
        description:
          "LangWatchQL runs by caller, outcome (ok, empty, or the error code) and target (shared or private ClickHouse)",
        zeroSeries: [...LWQL_TELEMETRY_CALLERS, LWQL_UNNAMED_CALLER].flatMap((caller) =>
          LWQL_TARGETS.map((target) => ({ caller, outcome: MEMORY_LIMIT_OUTCOME, target })),
        ),
      }),
      duration: histogram({
        name: "lwql_query_duration_seconds",
        description: "LangWatchQL run time, the database's plus hydration's, by caller",
      }),
      rowsRead: histogram({
        name: "lwql_rows_read",
        description: "Rows the database read for one LangWatchQL run, by caller",
      }),
      widgetFailures: counter({
        name: "lwql_dashboard_widget_failures_total",
        description: "Failed dashboard widget runs by stock widget (or custom) and outcome",
        zeroSeries: [...LWQL_STOCK_WIDGET_IDS, LWQL_CUSTOM_WIDGET_TEMPLATE].map((template) => ({
          template,
          outcome: MEMORY_LIMIT_OUTCOME,
        })),
      }),
    });
  }

  private readonly queryHashKey: Uint8Array;
  private readonly runs: CounterHandle;
  private readonly duration: HistogramHandle;
  private readonly rowsRead: HistogramHandle;
  private readonly widgetFailures: CounterHandle;

  private constructor(parts: {
    queryHashKey: Uint8Array;
    runs: CounterHandle;
    duration: HistogramHandle;
    rowsRead: HistogramHandle;
    widgetFailures: CounterHandle;
  }) {
    this.queryHashKey = parts.queryHashKey;
    this.runs = parts.runs;
    this.duration = parts.duration;
    this.rowsRead = parts.rowsRead;
    this.widgetFailures = parts.widgetFailures;
  }

  /** A run that answered: counted as ok or empty on its target, with its time and rows read. */
  recordAnswered({
    telemetry,
    target,
    rowsReturned,
    rowsRead,
    elapsedMs,
  }: {
    telemetry: LangWatchQLRunTelemetry | undefined;
    target: LangWatchQLTarget;
    rowsReturned: number;
    rowsRead: number;
    elapsedMs: number;
  }): LangWatchQLRunOutcome {
    const caller = langWatchQLTelemetryCaller(telemetry);
    const outcome = rowsReturned > 0 ? "ok" : "empty";
    this.runs.inc({ caller, outcome, target });
    this.duration.observe(elapsedMs / 1000, { caller });
    this.rowsRead.observe(rowsRead, { caller });
    return outcome;
  }

  /** A run's own log-line fields: the caller, the widget's ids, and the keyed query hash. */
  fieldsFor({
    telemetry,
    sql,
  }: {
    telemetry: LangWatchQLRunTelemetry | undefined;
    sql: string;
  }): Readonly<Record<string, string | readonly string[]>> {
    return langWatchQLTelemetryFields({ telemetry, sql, queryHashKey: this.queryHashKey });
  }

  /**
   * A run refused or failed anywhere on its way: counted under its error code and the target the
   * caller resolved (shared when refused before a route chose one), a widget's also by its stock
   * widget, and logged at its fault's level with the projects it ran over, to find it by project.
   */
  recordFailed({
    telemetry,
    sql,
    error,
    projectIds = [],
    target,
  }: {
    telemetry: LangWatchQLRunTelemetry | undefined;
    sql: string;
    error: unknown;
    projectIds?: readonly string[];
    target: LangWatchQLTarget;
  }): void {
    const outcome = langWatchQLFailureOutcome(error);
    this.runs.inc({ caller: langWatchQLTelemetryCaller(telemetry), outcome, target });
    const widgetFailure = langWatchQLWidgetFailureLabels({ telemetry, outcome });
    if (widgetFailure.kind === "widget_failure") this.widgetFailures.inc(widgetFailure.labels);
    const fields = langWatchQLTelemetryFields({
      telemetry,
      sql,
      queryHashKey: this.queryHashKey,
      projectIds,
    });
    const reads = langWatchQLFailureReads(error);
    logger[langWatchQLFailureLevel(error)](
      {
        ...fields,
        outcome,
        ...(error instanceof HandledError ? { code: error.code } : {}),
        ...(reads.length > 0 ? { reads } : {}),
      },
      "LangWatchQL failed",
    );
  }
}
