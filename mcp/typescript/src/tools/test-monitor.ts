import {
  backtestMonitor,
  backtestMonitorOnDataset,
  type MonitorPreviewBody,
  type MonitorTestBody,
  type MonitorTestSpending,
  previewMonitor,
  testMonitor,
} from "../langwatch-api-monitors.ts";
import { monitorToolError, monitorToolText, type MonitorToolResult } from "./create-monitor.ts";
import { verdictOf } from "./get-monitor-results.ts";

const HIDDEN_TEXT =
  "- Hidden: the project hides captured content from this API key, so the variables show no hidden text";
const HIDDEN_FROM_JUDGE = `${HIDDEN_TEXT} and the judge did not read it`;

const CONDITIONS_AT_BATCH =
  "preconditions are not read at batch level. Put the condition in the query instead.";

const VALUE_SHOWN = 300;

/** The tool's parameters: the request's fields, with the last days as a number. */
type PreviewMonitorParams = Omit<MonitorPreviewBody, "window"> & { days?: number };
type TestMonitorParams = Omit<MonitorTestBody, "window"> & { days?: number };
type BacktestMonitorParams = TestMonitorParams & {
  datasetId?: string;
  columns?: Record<string, string>;
  expectedColumn?: string;
};

const bodyOf = <Params extends { days?: number }>({ days, ...params }: Params) => ({
  ...params,
  ...(days === undefined ? {} : { window: { days } }),
});

/** One value on one line, cut to what is worth an agent's context. */
function valueText(value: unknown): string {
  const text = (typeof value === "string" ? value : (JSON.stringify(value) ?? ""))
    .replaceAll(/\s+/g, " ")
    .trim();
  return text.length > VALUE_SHOWN ? `${text.slice(0, VALUE_SHOWN)}...` : text;
}

/** A small amount keeps its first digits: one judge call often costs less than a cent. */
function usdText(amount: number): string {
  const digits = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 3 }).format(amount);
  return `${digits} USD`;
}

function spendingLines(spending: MonitorTestSpending): string[] {
  const { limitUsd, totalCostUsd, judgeCalls, unknownCostCalls, hasLateCosts } = spending;
  const limit = limitUsd === null ? "" : `, limit ${usdText(limitUsd)}`;
  const known = totalCostUsd === null ? "unknown" : usdText(totalCostUsd);
  const isPartial = unknownCostCalls > 0 || hasLateCosts;
  const total = totalCostUsd !== null && isPartial ? `at least ${known}` : known;
  return [
    `- Cost: ${total} (${judgeCalls} judge calls${limit})`,
    ...(unknownCostCalls > 0
      ? [
          `- ${unknownCostCalls} of ${judgeCalls} calls answered no cost, so what they cost is unknown, not zero. limitUsd cannot stop such calls: only the number of rows caps them, which is limit, or the ids in traceIds.`,
        ]
      : []),
    ...(spending.stoppedAtLimit
      ? ["- Stopped at limitUsd: the rows marked skipped were not judged."]
      : []),
    ...(hasLateCosts
      ? ["- A call was still running when the request ended. Its cost is recorded later."]
      : []),
  ];
}

/** What a run on traces cost, and whether the key hid their text from the judge. */
function traceRunLines(spending: MonitorTestSpending): string[] {
  return [...spendingLines(spending), ...(spending.contentHidden ? [HIDDEN_FROM_JUDGE] : [])];
}

/** Conditions a batch would leave unread, so what they leave out would be judged and paid. */
const sendsUnreadConditions = ({ level, preconditions }: MonitorPreviewBody): boolean =>
  level === "batch" && preconditions !== undefined && preconditions.length > 0;

const detailsOf = (details: string | null): string => (details ? `: ${valueText(details)}` : "");

const NO_MATCH =
  "The query matched no trace in this window, so nothing was judged. Raise days, or check the query with platform_check_monitor_query.";

/** What to say when no row came back. Grouping the window into topics may still have cost. */
const noRowsText = (spending: MonitorTestSpending): string =>
  spending.judgeCalls === 0
    ? NO_MATCH
    : ["No row to show for the traces asked for.", ...spendingLines(spending)].join("\n");

/** Matches exist, but the conditions left out every one that was checked. */
const noneMetTheConditions = (checkedMatches: number): string =>
  `None of the newest ${checkedMatches} traces the query matches met the conditions. Older ones were not checked. Put the condition in the query, or change the preconditions.`;

/** Handles platform_preview_monitor: the newest traces a query picks. Runs no judge. */
export async function handlePreviewMonitor(
  params: PreviewMonitorParams,
): Promise<MonitorToolResult> {
  if (sendsUnreadConditions(params)) return monitorToolError(CONDITIONS_AT_BATCH);
  const { traces, hasMore, cutToDays, checkedMatches, contentHidden } = await previewMonitor(
    bodyOf(params),
  );
  if (traces.length === 0) {
    const isCut = hasMore && checkedMatches !== undefined;
    return monitorToolText(isCut ? noneMetTheConditions(checkedMatches) : NO_MATCH);
  }
  const lines = traces.flatMap(({ traceId, conversationId, variables }) => [
    `- trace ${traceId}${conversationId ? `, conversation ${conversationId}` : ""}`,
    ...Object.entries(variables).map(([name, value]) => `  ${name}: ${valueText(value)}`),
  ]);
  return monitorToolText(
    [
      `The newest ${traces.length} it picks:`,
      ...lines,
      ...(hasMore ? ["- More traces match."] : []),
      ...(cutToDays === null ? [] : [`- The project keeps traces for ${cutToDays} days.`]),
      ...(contentHidden ? [HIDDEN_TEXT] : []),
      "Next: platform_test_monitor with the same fields and a limitUsd the user agreed to",
    ].join("\n"),
  );
}

/** Handles platform_test_monitor: the judge on the newest matches, storing no result. */
export async function handleTestMonitor(
  params: TestMonitorParams,
  signal?: AbortSignal,
): Promise<MonitorToolResult> {
  if (sendsUnreadConditions(params)) return monitorToolError(CONDITIONS_AT_BATCH);
  const result = await testMonitor(bodyOf(params), signal);
  if (result.traces.length === 0) return monitorToolText(noRowsText(result));
  return monitorToolText(
    [
      "Judged, and stored no result:",
      ...result.traces.map(
        (trace) => `- ${verdictOf(trace)}, trace ${trace.traceId}${detailsOf(trace.details)}`,
      ),
      ...traceRunLines(result),
    ].join("\n"),
  );
}

const agreementLine = (
  { matched, compared }: { matched: number; compared: number },
  comparedWith: string,
): string =>
  compared === 0
    ? `- Agreement: no ${comparedWith} to compare with`
    : `- Agreement: ${matched} of ${compared} match the ${comparedWith}`;

async function backtestOnTraces(
  params: TestMonitorParams,
  signal: AbortSignal | undefined,
): Promise<MonitorToolResult> {
  if (sendsUnreadConditions(params)) return monitorToolError(CONDITIONS_AT_BATCH);
  const result = await backtestMonitor(bodyOf(params), signal);
  if (result.rows.length === 0) return monitorToolText(noRowsText(result));
  return monitorToolText(
    [
      "Judged past traces, and stored no result:",
      ...result.rows.map((row) => {
        const stored = row.previous ? ` (stored: ${verdictOf(row.previous)})` : "";
        return `- ${verdictOf(row)}${stored}, trace ${row.traceId}${detailsOf(row.details)}`;
      }),
      agreementLine(result.agreement, "stored results"),
      ...traceRunLines(result),
    ].join("\n"),
  );
}

const TRACE_FIELDS = [
  "query",
  "level",
  "schedule",
  "preconditions",
  "days",
  "traceIds",
  "conversationIds",
] as const satisfies readonly (keyof BacktestMonitorParams)[];

/**
 * Handles platform_backtest_monitor: past traces beside the results the saved evaluation stored,
 * or, with datasetId, a dataset's rows beside their expected answers.
 */
export async function handleBacktestMonitor(
  params: BacktestMonitorParams,
  signal?: AbortSignal,
): Promise<MonitorToolResult> {
  const { datasetId, columns, expectedColumn, ...onTraces } = params;
  if (datasetId === undefined) {
    if (columns === undefined && expectedColumn === undefined) {
      return backtestOnTraces(onTraces, signal);
    }
    return monitorToolError("columns and expectedColumn need datasetId. Nothing was judged.");
  }
  const refused = TRACE_FIELDS.filter((name) => params[name] !== undefined);
  if (refused.length > 0) {
    return monitorToolError(
      `${refused.join(", ")} chooses traces. Leave it out with datasetId. Nothing was judged.`,
    );
  }
  if (columns === undefined) {
    return monitorToolError(
      "datasetId needs columns, the dataset column each of the evaluator's variables reads. Nothing was judged.",
    );
  }
  const { monitorId, evaluatorId, evaluatorLabel, evaluatorVersion, evaluator } = params;
  const { limit, limitUsd } = params;
  const result = await backtestMonitorOnDataset(
    {
      monitorId,
      evaluatorId,
      evaluatorLabel,
      evaluatorVersion,
      evaluator,
      datasetId,
      columns,
      expectedColumn,
      limit,
      limitUsd,
    },
    signal,
  );
  return monitorToolText(
    [
      "Judged the dataset's rows, and stored no result:",
      ...result.rows.map((row) => {
        const expected = row.expected === null ? "" : ` (expected: ${valueText(row.expected)})`;
        return `- ${verdictOf(row)}${expected}, row ${row.rowId}${detailsOf(row.details)}`;
      }),
      agreementLine(result.agreement, "expected answers"),
      ...spendingLines(result),
    ].join("\n"),
  );
}
