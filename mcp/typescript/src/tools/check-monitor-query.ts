import {
  describeMonitorQuery,
  estimateMonitor,
  getMonitorDefaults,
  type MonitorEndRule,
  type MonitorEstimate,
  type MonitorPrecondition,
  type MonitorQueryDefaults,
  type MonitorQueryDescription,
  type MonitorQueryIssue,
  type MonitorSchedule,
} from "../langwatch-api-monitors.ts";
import {
  isConversationLevel,
  monitorToolError,
  monitorToolText,
  type MonitorToolResult,
} from "./create-monitor.ts";
import { variableNames } from "./format-monitor.ts";

/** A batch draft is checked under some schedule; when it runs does not change what it matches. */
const CHECKED_SCHEDULE: MonitorSchedule = { cron: "0 0 * * *", timezone: "UTC" };

function issueLine(issue: MonitorQueryIssue): string {
  const place = issue.at ? ` (line ${issue.at.line}, column ${issue.at.column})` : "";
  return `- ${issue.field}: ${issue.message}${place}`;
}

/** `traces` is counted over one day, whatever window the matches are counted over. */
const TRAFFIC_DAYS = 1;

/** A daily rate, or the count over the window when it comes to less than one a day. */
function rate(figure: { perDay: number; isAtLeast: boolean }, days: number): string {
  if (figure.perDay < 1 && !figure.isAtLeast) {
    const count = Math.round(figure.perDay * days);
    return `${count === 0 ? "none" : `about ${count}`} in ${days === 1 ? "the last day" : `${days} days`}`;
  }
  const count = Math.round(figure.perDay).toLocaleString("en-GB");
  return `${figure.isAtLeast ? "at least" : "about"} ${count} a day`;
}

const NO_COST_NOTES: Partial<Record<string, string>> = {
  own_model: "your own decision model is billed by its provider",
  own_unavailable: "this model can't run here",
  hosted_off: "hosted models are off for this organization",
};

function costLine(costPerDayUsd: number | null, detail: string | undefined): string {
  if (costPerDayUsd === null) {
    const note = NO_COST_NOTES[detail ?? ""];
    return `- Cost: unknown${note ? `, ${note}` : ""}`;
  }
  if (costPerDayUsd > 0 && costPerDayUsd < 0.01) return "- Cost: under 0.01 USD a day";
  return `- Cost: about ${costPerDayUsd.toFixed(2)} USD a day`;
}

/** The names the evaluator reads that the query does not select. */
function missingFor(
  reads: NonNullable<MonitorQueryDefaults["evaluator"]>,
  selected: readonly string[],
): string[] {
  const missing = reads.variables.filter((name) => !selected.includes(name));
  return !reads.needsAll && missing.length < reads.variables.length ? [] : missing;
}

interface CheckMonitorQueryParams {
  level?: string;
  query?: string;
  evaluatorId?: string;
  endRule?: MonitorEndRule;
  schedule?: MonitorSchedule;
  sample?: number;
  preconditions?: MonitorPrecondition[];
}

/** The query to check, the default of the level when none is sent. */
function draftOf(params: CheckMonitorQueryParams, defaults: MonitorQueryDefaults) {
  const level = params.level ?? "trace";
  const endRule = params.endRule ?? defaults.endRule;
  const schedule = params.schedule ?? (level === "batch" ? CHECKED_SCHEDULE : undefined);
  return {
    level,
    query: params.query ?? defaults.query,
    ...(isConversationLevel(level) && endRule ? { endRule } : {}),
    ...(schedule ? { schedule } : {}),
  };
}

function issuesOf(
  description: MonitorQueryDescription,
  evaluator: MonitorQueryDefaults["evaluator"],
): MonitorQueryIssue[] {
  if (!description.valid) return description.issues;
  return evaluator?.engine.kind === "query" ? (description.deterministicIssues ?? []) : [];
}

/** The engines that call no model: the platform counts their runs as calls all the same. */
const MODEL_FREE_ENGINES = ["code", "query"];

function estimateLines(
  estimate: MonitorEstimate,
  evaluator: MonitorQueryDefaults["evaluator"],
): string[] {
  if (!estimate.valid) return ["- It could not be counted:", ...estimate.issues.map(issueLine)];
  const { matched, matchedUnit, traces, window, calls, costPerDayUsd } = estimate;
  // An older LangWatch does not say what it counted.
  const unit = matchedUnit ? ` (${matchedUnit}s)` : "";
  const callsModel = evaluator !== null && !MODEL_FREE_ENGINES.includes(evaluator.engine.kind);
  const over = window.days === 1 ? "the last day" : `the last ${window.days} days`;
  return [
    `- Matched: ${rate(matched, window.days)}${unit}, counted over ${over}`,
    `- Traces in the project: ${rate(traces, TRAFFIC_DAYS)}`,
    ...(callsModel ? [`- Model calls: ${rate(calls, window.days)}`] : []),
    ...(evaluator ? [costLine(costPerDayUsd, estimate.pricing?.detail)] : []),
  ];
}

/**
 * Handles the platform_check_monitor_query MCP tool: whether the query can be saved and about
 * how much it matched. Counts and issues only, never trace content; nothing is saved.
 */
export async function handleCheckMonitorQuery(
  params: CheckMonitorQueryParams,
): Promise<MonitorToolResult> {
  const { evaluatorId, sample, preconditions } = params;
  if (params.level === "batch" && preconditions?.length) {
    return monitorToolError(
      "preconditions are not read at batch level. Put the condition in the query instead.",
    );
  }
  const defaults = await getMonitorDefaults({ level: params.level ?? "trace", evaluatorId });
  const { evaluator } = defaults;
  const draft = draftOf(params, defaults);
  const { query } = draft;

  const description = await describeMonitorQuery(draft);
  const issues = issuesOf(description, evaluator);
  if (!description.valid || issues.length > 0) {
    return monitorToolError(["The query cannot be saved.", ...issues.map(issueLine)].join("\n"));
  }

  const selected = description.matchPlan.variables.map((variable) => variable.name);
  const missing = evaluator ? missingFor(evaluator, selected) : [];
  const estimate = await estimateMonitor({
    level: isConversationLevel(draft.level) ? "conversation" : draft.level,
    query,
    ...(sample !== undefined && sample < 1 ? { sample } : {}),
    engine: evaluator?.engine ?? { kind: "query" },
    ...(preconditions?.length ? { preconditions } : {}),
  });
  return monitorToolText(
    [
      missing.length > 0
        ? `The query parses, but the evaluator reads ${variableNames(missing)}, which it does not select. Select each AS that name.`
        : "The query can be saved.",
      `- Variables: ${variableNames(selected) || "none"}`,
      ...estimateLines(estimate, evaluator),
      "```sql",
      query,
      "```",
    ].join("\n"),
  );
}
