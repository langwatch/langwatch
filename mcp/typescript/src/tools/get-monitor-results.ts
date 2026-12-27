import {
  getMonitorBatches,
  getMonitorLatestResults,
  getMonitorResults,
  getMonitorTopics,
  type MonitorBatch,
  type MonitorLatestResult,
  type MonitorResultMetric,
  type MonitorResults,
  type MonitorResultsSummaries,
  type MonitorResultTotals,
  type MonitorVerdict,
} from "../langwatch-api-monitors.ts";
import { monitorToolError, monitorToolText, type MonitorToolResult } from "./create-monitor.ts";

type MonitorResultView = "overview" | "latest" | "batches" | "topics";

const DEFAULT_DAYS = 7;
const LABELS_SHOWN = 3;
export const HIDDEN_CONTENT =
  "- Hidden: the project hides captured content from this API key, so details, errors and reasons are left out";

interface GetMonitorResultsParams {
  id: string;
  view?: MonitorResultView;
  days?: number;
  failed?: boolean;
  limit?: number;
  outcomeMonitorId?: string;
}

/** The views each parameter means something to; any other view refuses it. */
const TAKEN_BY: Record<"days" | "failed" | "limit" | "outcomeMonitorId", MonitorResultView[]> = {
  days: ["overview", "latest", "topics"],
  failed: ["latest"],
  limit: ["latest", "batches"],
  outcomeMonitorId: ["topics"],
};

const percent = (share: number): string => `${Math.round(share * 100)}%`;

/** The result an evaluation leads with, in words. */
function resultLabel(metric: MonitorResultMetric, totals: MonitorResultTotals): string {
  if (metric === "pass_rate" && totals.passRate !== null) {
    return `${percent(totals.passRate)} passed (${totals.passed} of ${totals.passCount})`;
  }
  if (metric === "score" && totals.meanScore !== null) {
    return `mean score ${totals.meanScore.toFixed(2)} (${totals.scoreCount} scored)`;
  }
  if (metric === "label") {
    const shown = totals.labels.slice(0, LABELS_SHOWN);
    return shown.map(({ label, share }) => `${label} ${percent(share)}`).join(", ");
  }
  return "no result yet";
}

function costLabel(costUsd: number | null, costHidden?: true): string {
  if (costHidden) return "hidden, this API key lacks cost:view";
  if (costUsd === null) return "not recorded";
  return costUsd > 0 && costUsd < 0.01 ? "under 0.01 USD" : `${costUsd.toFixed(2)} USD`;
}

/** The last seven days of one monitor for its line in the list; empty without a summary. */
export function monitorWeekLabel({
  monitorId,
  summaries,
}: {
  monitorId: string;
  summaries: MonitorResultsSummaries;
}): string {
  const summary = summaries.evaluations.find((candidate) => candidate.monitorId === monitorId);
  if (!summary) return "";
  const { metric, totals } = summary;
  const cost = costLabel(totals.costUsd, summaries.costHidden);
  return `; last 7 days: ${resultLabel(metric, totals)}, ${totals.runs} runs, cost ${cost}`;
}

const minuteOf = (epochMs: number): string =>
  `${new Date(epochMs).toISOString().slice(0, 16).replace("T", " ")} UTC`;

const overLast = (days: number): string => (days === 1 ? "the last day" : `the last ${days} days`);

function overviewLines(results: MonitorResults): string[] {
  const { metric, totals, versions, failureReasons = [], lateTraces = 0 } = results;
  return [
    `- Result: ${resultLabel(metric, totals)}`,
    `- Runs: ${totals.runs} judged, ${totals.errors} errors, ${totals.skipped} skipped`,
    `- Cost: ${costLabel(totals.costUsd, results.costHidden)}`,
    ...(lateTraces > 0 ? [`- Arrived too late to judge: ${lateTraces} traces`] : []),
    ...(versions.length > 1
      ? versions.map(
          ({ version, totals: ofVersion }) =>
            `- ${version === null ? "No version" : `Version ${version}`}: ${resultLabel(metric, ofVersion)}, ${ofVersion.runs} judged`,
        )
      : []),
    ...failureReasons.map(
      ({ status, message, count }) =>
        `- ${status === "error" ? "Error" : "Skipped"}, ${count} times: ${message}`,
    ),
    ...(results.contentHidden ? [HIDDEN_CONTENT] : []),
  ];
}

async function overview({ id, days = DEFAULT_DAYS }: GetMonitorResultsParams): Promise<string[]> {
  const results = await getMonitorResults({ id, days });
  const { runs, errors, skipped, passed, passCount } = results.totals;
  const hasFailures = errors > 0 || passCount > passed;
  const next =
    runs + errors + skipped === 0
      ? `platform_get_monitor with id "${id}", to check it is enabled and what its query matches`
      : `platform_get_monitor_results with id "${id}", view "latest"${hasFailures ? ", failed true" : ""} and days ${days}`;
  return [`Results of ${id} over ${overLast(days)}:`, ...overviewLines(results), `Next: ${next}`];
}

/** What one result answered: pass, fail, error or skipped, then its score and label. */
export function verdictOf({ status, passed, score, label }: MonitorVerdict): string {
  if (status !== "processed") return status;
  const verdict = passed === null ? [] : [passed ? "pass" : "fail"];
  const scored = score === null ? [] : [String(Number(score.toFixed(2)))];
  return [...verdict, ...scored, ...(label ? [label] : [])].join(" ") || "judged";
}

function latestLine(result: MonitorLatestResult): string {
  const name = result.traceName ? ` (${result.traceName})` : "";
  const details = result.details ? `: ${result.details}` : "";
  return `- ${verdictOf(result)}, trace ${result.traceId}${name}, ${minuteOf(result.occurredAt)}${details}`;
}

async function latest(params: GetMonitorResultsParams): Promise<string[]> {
  const { id, days = DEFAULT_DAYS, limit, failed } = params;
  const { results, contentHidden } = await getMonitorLatestResults({
    id,
    days,
    limit,
    ...(failed ? { failed } : {}),
  });
  const [first] = results;
  const what = failed ? "failed results" : "results";
  if (!first) return [`No ${what} of ${id} over ${overLast(days)}.`];
  return [
    `Newest ${what} of ${id} over ${overLast(days)}:`,
    ...results.map(latestLine),
    ...(contentHidden ? [HIDDEN_CONTENT] : []),
    `Next: get_trace with traceId "${first.traceId}"`,
  ];
}

function batchLine(batch: MonitorBatch): string {
  const judged = batch.resultsGone
    ? "results no longer kept"
    : `${batch.judged} of ${batch.sent} judged, ${batch.skipped + batch.capped} skipped, ${batch.failed} failed`;
  const error = batch.error ? `: ${batch.error}` : "";
  return `- ${minuteOf(batch.periodStart)} to ${minuteOf(batch.periodEnd)}, ${batch.status}: ${batch.matched} matched, ${judged}${error}`;
}

async function batches({ id, limit }: GetMonitorResultsParams): Promise<string[]> {
  const { batches: periods, contentHidden } = await getMonitorBatches({ id, limit });
  if (periods.length === 0) {
    return [
      `${id} has no batches: it has not run yet, or it is not at batch level.`,
      `Next: platform_get_monitor with id "${id}", to read its level and schedule`,
    ];
  }
  return [
    `Batches of ${id}, newest first:`,
    ...periods.map(batchLine),
    ...(contentHidden ? [HIDDEN_CONTENT] : []),
  ];
}

async function topics(params: GetMonitorResultsParams): Promise<string[]> {
  const { id, days = DEFAULT_DAYS, outcomeMonitorId } = params;
  const answer = await getMonitorTopics({ id, days, outcomeMonitorId });
  if (answer.topics.length === 0) return [`No topics of ${id} over ${overLast(days)}.`];
  if (outcomeMonitorId !== undefined && answer.outcome?.monitorId !== outcomeMonitorId) {
    // The server falls back to another evaluation, whose share would read as this one's.
    const usable = answer.outcomes.map(({ monitorId, name }) => `${monitorId} (${name})`);
    throw new Error(
      `outcomeMonitorId "${outcomeMonitorId}" judged none of these items. ${usable.length > 0 ? `Send one of these ids: ${usable.join(", ")}` : "Leave it out: no other online evaluation judged them"}.`,
    );
  }
  return [
    `Topics of ${id} over ${overLast(days)}, ${answer.totalItems} items:`,
    ...answer.topics.map(({ name, items, share, resolved }) => {
      const passed = resolved
        ? `, ${percent(resolved.share)} resolved (${resolved.passed} of ${resolved.judged})`
        : "";
      return `- ${name}: ${items} items, ${percent(share)}${passed}`;
    }),
    ...(answer.outcome
      ? [`Resolved means passed by ${answer.outcome.name} (id: ${answer.outcome.monitorId}).`]
      : []),
  ];
}

const VIEWS: Record<MonitorResultView, (params: GetMonitorResultsParams) => Promise<string[]>> = {
  overview,
  latest,
  batches,
  topics,
};

/** The parameters sent that the view would ignore, each with the views that take it. */
function refusedParameters(params: GetMonitorResultsParams, view: MonitorResultView): string[] {
  return (Object.keys(TAKEN_BY) as (keyof typeof TAKEN_BY)[])
    .filter((name) => params[name] !== undefined && !TAKEN_BY[name].includes(view))
    .map((name) => `${name} is only for view ${TAKEN_BY[name].join(" or ")}`);
}

/**
 * Handles the platform_get_monitor_results MCP tool: what an online evaluation answered, as its
 * Results tab reads it, under the API key's own view of cost and captured content.
 */
export async function handleGetMonitorResults(
  params: GetMonitorResultsParams,
): Promise<MonitorToolResult> {
  const { view = "overview" } = params;
  const refused = refusedParameters(params, view);
  if (refused.length > 0) return monitorToolError(`${refused.join(". ")}. Leave it out.`);
  return monitorToolText((await VIEWS[view](params)).join("\n"));
}
