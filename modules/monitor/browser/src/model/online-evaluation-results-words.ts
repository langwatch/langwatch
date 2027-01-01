/**
 * How the online evaluations list and the Results tab put an evaluation's results into words:
 * engine and level names, the week's result, cost a day, the cap and the window's buckets.
 * Spec: modules/monitor/specs/online-evaluation-results-screens.feature.
 */

import { formatCurrency } from "@langwatch/design-system/format-currency";
import {
  ONLINE_EVALUATION_RESULTS_MAX_WINDOW_DAYS,
  type OnlineEvaluationResults,
  type OnlineEvaluationResultTotals,
  type OnlineEvaluationSummaries,
} from "@langwatch/evaluation-contract";
import {
  engineRunsCode,
  evaluatorModelsOf,
  readEvaluatorEngine,
  PII_DETECTION_EVALUATOR,
  PLAIN_CHECK_TYPES,
  TOPIC_CLUSTERING_EVALUATOR_TYPE,
  type EvaluatorEngineKind,
} from "@langwatch/evaluator-contract";
import {
  isInstantEvalJudgedModelId,
  type SavedModelNotice,
} from "@langwatch/model-provider-contract";
import { batchItemOf } from "@langwatch/monitor-contract/draft";
import { Temporal, toEpochMs } from "@langwatch/time";
import { LATE_TRACE_LIMIT_MS } from "@langwatch/trace-contract";

import { EVALS_JUDGE_MODEL, LANGWATCH_JUDGE_MODEL } from "./decision-models.ts";
import { reasonTextOf, skipDetailOf, skipWaitsForRaise } from "./online-evaluation-skip-words.ts";

export type OnlineEvaluationSummary = OnlineEvaluationSummaries["evaluations"][number];

/** What the page says beside the status of PII detection; null when nothing. */
export type PiiStatus = "off_guardrail" | "price_unconfirmed" | "maximum_reached" | null;

/** One row of the list: the monitor as stored and its last seven days, when it ran. */
export type OnlineEvaluationSummaryRow = {
  id: string;
  name: string;
  checkType: string;
  level: string;
  /** The stored query, which says what a batch judges; absent when it has none. */
  query?: string | null | undefined;
  enabled: boolean;
  autoPausedReason: string | null;
  autoPausedCause?: string | null;
  executionMode: string;
  /** What to say beside the status of PII detection; absent for any other engine. */
  piiStatus?: PiiStatus;
  createdByName: string | null;
  /** Epoch milliseconds; null when the list did not carry it. */
  createdAt: number | null;
  evaluator: { type: string; config: unknown; engine?: unknown; workflowId?: string | null } | null;
  summary: OnlineEvaluationSummary | undefined;
  /** What to say when its model shut down, or shuts down within 30 days. */
  modelNotice?: SavedModelNotice | undefined;
};

const ENGINE_NAMES: Record<EvaluatorEngineKind, string> = {
  llm_judge: "LLM judge",
  decision: "Decision model",
  agent: "Agent judge",
  code: "Code",
  query: "Exact checks",
  specialised: "Ready-made check",
};

/** Each engine keeps one badge colour everywhere it shows. */
const ENGINE_PALETTES: Record<EvaluatorEngineKind, string> = {
  llm_judge: "blue",
  decision: "teal",
  agent: "purple",
  code: "gray",
  query: "orange",
  specialised: "yellow",
};

/** What an engine badge draws: its kind picks the icon, the palette its colour. */
export type EngineBadgeKind = EvaluatorEngineKind | "topics" | "pii" | "workflow";
export type EngineBadge = { kind: EngineBadgeKind; name: string; palette: string };

/** One engine's badge, as every screen names and colours it. */
export function engineBadgeOfKind(kind: EvaluatorEngineKind): EngineBadge {
  return { kind, name: ENGINE_NAMES[kind], palette: ENGINE_PALETTES[kind] };
}

/** Topic clustering runs the specialised engine but reads as its own kind (ADR-262). */
const TOPIC_CLUSTERING_BADGE: EngineBadge = {
  kind: "topics",
  name: "Topic clustering",
  palette: "cyan",
};

/** PII detection runs the specialised engine but reads as its own kind, as the editor shows it. */
const PII_DETECTION_BADGE: EngineBadge = { kind: "pii", name: "PII detection", palette: "pink" };

/** A workflow runs as code but is built in Studio, so it reads as its own kind. */
const WORKFLOW_BADGE: EngineBadge = { kind: "workflow", name: "Workflow", palette: "gray" };

/** The engine an evaluation's evaluator runs; one named by its check type when it has none. */
export function engineBadgeOf({
  checkType,
  evaluator,
}: {
  checkType: string;
  evaluator: { type: string; config: unknown; engine?: unknown; workflowId?: string | null } | null;
}): EngineBadge | null {
  const read = readEvaluatorEngine({
    type: evaluator?.type ?? "evaluator",
    config: evaluator ? evaluator.config : { evaluatorType: checkType },
    engine: evaluator?.engine,
    workflowId: evaluator?.workflowId ?? null,
    isDecisionModel: isInstantEvalJudgedModelId,
  });
  if (read.kind !== "engine") return null;
  if (
    read.engine.kind === "specialised" &&
    read.engine.evaluatorType === TOPIC_CLUSTERING_EVALUATOR_TYPE
  ) {
    return TOPIC_CLUSTERING_BADGE;
  }
  if (read.engine.kind === "specialised" && read.engine.evaluatorType === PII_DETECTION_EVALUATOR) {
    return PII_DETECTION_BADGE;
  }
  const { engine } = read;
  if (engine.kind === "code" && engine.source === "workflow") return WORKFLOW_BADGE;
  if (engine.kind === "specialised" && PLAIN_CHECK_TYPES.has(engine.evaluatorType)) {
    return engineBadgeOfKind("query");
  }
  // LangWatch Evals and Judge answer as a decision model and are picked as an LLM judge.
  if (engine.kind === "decision" && evaluationModelsOf(evaluator).some(isPickedAsLlmJudge)) {
    return engineBadgeOfKind("llm_judge");
  }
  return engineBadgeOfKind(engineRunsCode(engine) ? "code" : engine.kind);
}

/** Whether an LLM judge, never a Decision model, is where this model is picked. */
function isPickedAsLlmJudge(model: string): boolean {
  return model === EVALS_JUDGE_MODEL.value || model === LANGWATCH_JUDGE_MODEL.value;
}

/** The models an evaluation's evaluator calls, which its own settings name at run time. */
export function evaluationModelsOf(evaluator: { type: string; config: unknown } | null): string[] {
  return evaluator ? evaluatorModelsOf(evaluator) : [];
}

/** How a deterministic evaluation's verdicts read as matches: a match fails, or a match passes. */
export type MatchReading = Readonly<{ failOnMatch: boolean }>;

/** The match reading of an evaluator whose result is its query's Matched or No match (ADR-247). */
export function matchReadingOf(
  evaluator: { type: string; config: unknown; engine?: unknown; workflowId?: string | null } | null,
): MatchReading | undefined {
  if (!evaluator) return undefined;
  const read = readEvaluatorEngine({
    type: evaluator.type,
    config: evaluator.config,
    engine: evaluator.engine,
    workflowId: evaluator.workflowId ?? null,
    isDecisionModel: isInstantEvalJudgedModelId,
  });
  if (read.kind !== "engine" || read.engine.kind !== "query") return undefined;
  return read.engine.resultType === "matched"
    ? { failOnMatch: read.engine.failOnMatch }
    : undefined;
}

/** The label a deterministic run that did not match records (ADR-247). */
const NO_MATCH_LABEL = "No match";

/**
 * The match reading for these totals: only when every verdict in them is a Matched or No match
 * run, so a version, or a window, that also holds another engine's verdicts reads as a pass rate.
 */
function matchReadingFor({
  totals,
  matches,
}: {
  totals: OnlineEvaluationResultTotals;
  matches: MatchReading | undefined;
}): MatchReading | undefined {
  if (!matches || totals.passCount === 0) return undefined;
  const noMatch = totals.labels.find(
    (entry) => !entry.grouped && entry.label === NO_MATCH_LABEL,
  )?.count;
  return totals.matched + (noMatch ?? 0) === totals.passCount ? matches : undefined;
}

/** The level an evaluation judges at, as the editor names it. */
export function levelNameOf(level: string): string {
  if (level === "thread" || level === "conversation") return "Conversation";
  if (level === "batch") return "Batch";
  return "Trace";
}

/** What an evaluation judges, in the plural the list and the Results tab count. */
export function judgedNounOf(level: string | undefined): { one: string; many: string } {
  if (level === "thread" || level === "conversation") {
    return { one: "conversation", many: "conversations" };
  }
  return { one: "trace", many: "traces" };
}

/** The level its results count at: a batch counts the items it judges, never batches. */
export function resultsLevelOf({
  level,
  query,
}: {
  level: string | undefined;
  query: string | null | undefined;
}): string | undefined {
  return level === "batch" ? batchItemOf(query ?? undefined) : level;
}

/** "1 trace", "8 traces": a count with the level's noun. */
export function judgedCountOf({ value, level }: { value: number; level?: string | undefined }) {
  const noun = judgedNounOf(level);
  return `${value.toLocaleString("en-US")} ${value === 1 ? noun.one : noun.many}`;
}

/** Under the judged count: how many failed with an error or were skipped, when any were. */
export function notJudgedWordsOf({
  totals,
  level,
}: {
  totals: OnlineEvaluationResultTotals;
  level?: string | undefined;
}): string | undefined {
  const parts = [
    ...(totals.errors > 0
      ? [`${judgedCountOf({ value: totals.errors, level })} failed with an error`]
      : []),
    ...(totals.skipped > 0 ? [`${judgedCountOf({ value: totals.skipped, level })} skipped`] : []),
  ];
  return parts.length > 0 ? parts.join(", ") : undefined;
}

/** The list's warning on a week with failed runs, so a broken evaluation never reads as healthy. */
export type FailedRunsWarning = { text: string; judgesNothing: boolean };

export function failedRunsWarningOf({
  totals,
  level,
}: {
  totals: OnlineEvaluationResultTotals;
  level?: string | undefined;
}): FailedRunsWarning | null {
  if (totals.errors === 0) return null;
  if (totals.runs === 0) return { text: "Not judging", judgesNothing: true };
  return {
    text: `${judgedCountOf({ value: totals.errors, level })} failed with an error`,
    judgesNothing: false,
  };
}

export type FailureReasonRow = {
  status: "error" | "skipped";
  /** The chip: "Error" or "Skipped". */
  kind: string;
  message: string;
  /** "3 traces", in the level's noun. */
  count: string;
  /** Its share of every trace in the window, judged or not, 0 to 1. */
  share: number;
  /** "21% of the traces in this window". */
  shareText: string;
};

const KIND: Record<FailureReasonRow["status"], string> = { error: "Error", skipped: "Skipped" };

/** Why results were not judged, one row per stored text, the most frequent first. */
export function failureReasonRowsOf({
  reasons,
  totals,
  level,
}: {
  reasons: OnlineEvaluationResults["failureReasons"];
  totals: OnlineEvaluationResultTotals;
  level?: string | undefined;
}): FailureReasonRow[] {
  const all = totals.runs + totals.errors + totals.skipped;
  return (reasons ?? [])
    .toSorted((left, right) => right.count - left.count)
    .map((reason) => {
      const share = all > 0 ? Math.min(reason.count / all, 1) : 0;
      return {
        status: reason.status,
        kind: KIND[reason.status],
        message: reasonTextOf(reason.message, reason),
        count: judgedCountOf({ value: reason.count, level }),
        share,
        shareText: `${formatPercent(share)} of the ${judgedNounOf(level).many} in this window`,
      };
    });
}

const LATE_TRACE_LIMIT_DAYS = LATE_TRACE_LIMIT_MS / (24 * 60 * 60 * 1000);
const percent = (share: number) => `${Math.round(share * 100)}%`;
const count = (value: number) => value.toLocaleString("en-US");

export type ResultMetric = "pass_rate" | "score" | "label" | null;

/** One part of the week's bar: its share of the bar and the colour that means it. */
export type ResultBarPart = { ratio: number; color: string };

export type WeekResult = {
  /** The whole result in one line, as the By version table and hover read it. */
  text: string;
  /** Its first line in the list; the whole text when it has no detail of its own. */
  headline: string;
  /** Its second line in the list; null reads the judged count there. */
  detail: string | null;
  /** Empty when the result has no bar: nothing judged yet, or a score off a 0 to 1 scale. */
  bar: ResultBarPart[];
  /** True while the evaluation has judged nothing in the window. */
  waiting: boolean;
};

/** The result in its two lines and in one, so a label with a comma is never cut at it. */
export function resultWords({
  headline,
  detail = null,
}: {
  headline: string;
  detail?: string | null;
}): Pick<WeekResult, "text" | "headline" | "detail"> {
  return { text: detail === null ? headline : `${headline}, ${detail}`, headline, detail };
}

/** Labels have no verdict, so one neutral colour; red is kept for answers marked as failing. */
const NEUTRAL = "fg.subtle";

/**
 * "All 12 conversations skipped", "1 trace skipped": a window whose every run was skipped, with
 * why after it when a reason is given and reads: "All 12 conversations skipped: nothing to judge".
 */
export function allSkippedWordsOf({
  skipped,
  level,
  skipReason,
  skipCode,
}: {
  skipped: number;
  level?: string | undefined;
  skipReason?: string | null | undefined;
  /** The code that skip was stored with, when it has one. */
  skipCode?: string | null | undefined;
}): string {
  const counted = judgedCountOf({ value: skipped, level });
  const head = skipped === 1 ? `${counted} skipped` : `All ${counted} skipped`;
  const words = skipDetailOf(skipReason, { skipCode });
  return words ? `${head}: ${words}` : head;
}

/** A score or label window, else what the runs did without a verdict. */
function scoreOrLabelOf({
  metric,
  totals,
  level,
  skipReason,
  skipCode,
}: {
  metric: ResultMetric;
  totals: OnlineEvaluationResultTotals;
  level: string | undefined;
  skipReason: string | null | undefined;
  skipCode: string | null | undefined;
}): WeekResult {
  if (metric === "score" && totals.meanScore !== null) {
    const inRange = totals.meanScore >= 0 && totals.meanScore <= 1;
    return {
      ...resultWords({ headline: `Mean score ${formatScore(totals.meanScore)}` }),
      bar: inRange ? [{ ratio: totals.meanScore, color: "blue.solid" }] : [],
      waiting: false,
    };
  }
  const leading = totals.labels[0];
  if (metric === "label" && leading) {
    return {
      ...resultWords({
        headline: `${leading.grouped ? "Other labels" : leading.label} ${percent(leading.share)}`,
      }),
      bar: [{ ratio: leading.share, color: NEUTRAL }],
      waiting: false,
    };
  }
  if (totals.errors > 0) {
    return {
      ...resultWords({
        headline: `${judgedCountOf({ value: totals.errors, level })} failed with an error`,
      }),
      bar: [],
      waiting: false,
    };
  }
  if (totals.runs > 0) {
    // An evaluator that returns only details judged them, without anything to sum up.
    return { ...resultWords({ headline: "No verdict or score" }), bar: [], waiting: false };
  }
  if (totals.skipped > 0) {
    return {
      text: allSkippedWordsOf({ skipped: totals.skipped, level, skipReason, skipCode }),
      headline: allSkippedWordsOf({ skipped: totals.skipped, level }),
      detail: skipDetailOf(skipReason, { skipCode }),
      bar: [],
      waiting: false,
    };
  }
  return { ...resultWords({ headline: "Waiting for traces" }), bar: [], waiting: true };
}

/** How many traces arrived too late to be judged; null when none did, or it was not counted. */
export function lateTracesWordsOf(lateTraces: number | undefined): string | null {
  if (!lateTraces) return null;
  const isOne = lateTraces === 1;
  const traces = `${count(lateTraces)} ${isOne ? "trace" : "traces"} in this project`;
  const ran = `more than ${LATE_TRACE_LIMIT_DAYS} days after ${isOne ? "it" : "they"} ran`;
  return `${traces} arrived ${ran}, so ${isOne ? "it wasn't" : "they weren't"} judged on arrival`;
}

/**
 * The window's result as the list shows it: a pass rate, a mean score or the leading label; a
 * deterministic evaluation's matches as "42 matched of 2,140".
 */
export function resultOf({
  metric,
  totals,
  matches,
  level,
  skipReason,
  skipCode,
}: {
  metric: ResultMetric;
  totals: OnlineEvaluationResultTotals;
  matches?: MatchReading | undefined;
  /** The evaluation's level, so counts name traces or conversations. */
  level?: string | undefined;
  /** The stored text of the most common skip, for a window that skipped everything. */
  skipReason?: string | null | undefined;
  /** The code that skip was stored with, when it has one. */
  skipCode?: string | null | undefined;
}): WeekResult {
  const reading = matchReadingFor({ totals, matches });
  if (metric === "pass_rate" && reading) {
    const matched = totals.matched;
    return {
      ...resultWords({ headline: `${count(matched)} matched of ${count(totals.passCount)}` }),
      bar: [
        {
          ratio: matched / totals.passCount,
          color: reading.failOnMatch ? "red.solid" : "green.solid",
        },
      ],
      waiting: false,
    };
  }
  if (metric === "pass_rate" && totals.passRate !== null && totals.passCount > 0) {
    const failed = totals.passCount - totals.passed;
    return {
      ...resultWords({
        headline: `${percent(totals.passRate)} pass`,
        detail: `${count(failed)} of ${count(totals.passCount)} failed`,
      }),
      bar: [
        { ratio: totals.passed / totals.passCount, color: "green.solid" },
        { ratio: failed / totals.passCount, color: "red.solid" },
      ],
      waiting: false,
    };
  }
  return scoreOrLabelOf({ metric, totals, level, skipReason, skipCode });
}

function passRateWordsOf({
  totals,
  passRate,
}: {
  totals: OnlineEvaluationResultTotals;
  passRate: number;
}): { label: string; value: string; hint: string } {
  const failed = totals.passCount - totals.passed;
  return {
    label: "Pass rate",
    value: percent(passRate),
    hint: `${count(failed)} of ${count(totals.passCount)} failed`,
  };
}

/** The pass rate the chart draws, for a window whose headline counts its matches instead. */
export function matchedPassRateOf({
  results,
  matches,
}: {
  results: Pick<OnlineEvaluationResults, "metric" | "totals">;
  matches: MatchReading | undefined;
}): { label: string; value: string; hint: string } | undefined {
  const { metric, totals } = results;
  if (metric !== "pass_rate" || totals.passRate === null) return undefined;
  if (!matchReadingFor({ totals, matches })) return undefined;
  return passRateWordsOf({ totals, passRate: totals.passRate });
}

/** The result's headline figure on the Results tab; a deterministic one leads with its matches. */
export function headlineOf({
  metric,
  totals,
  matches,
  level,
}: {
  metric: ResultMetric;
  totals: OnlineEvaluationResultTotals;
  matches?: MatchReading | undefined;
  level?: string | undefined;
}): { label: string; value: string; hint: string } | null {
  if (metric === "pass_rate" && matchReadingFor({ totals, matches })) {
    const matched = totals.matched;
    return {
      label: "Matched",
      value: count(matched),
      hint: `of ${judgedCountOf({ value: totals.passCount, level })}, ${percent(matched / totals.passCount)}`,
    };
  }
  if (metric === "pass_rate" && totals.passRate !== null) {
    return passRateWordsOf({ totals, passRate: totals.passRate });
  }
  if (metric === "score" && totals.meanScore !== null) {
    return {
      label: "Mean score",
      value: formatScore(totals.meanScore),
      hint: `over ${count(totals.scoreCount)} scores`,
    };
  }
  const leading = totals.labels[0];
  if (metric === "label" && leading) {
    return {
      label: "Most common label",
      value: leading.grouped ? "Other labels" : leading.label,
      hint: `${percent(leading.share)} of ${judgedCountOf({ value: totals.runs, level })}`,
    };
  }
  return null;
}

export function formatScore(score: number): string {
  return Number.isInteger(score) ? String(score) : score.toFixed(2);
}

export function formatPercent(share: number): string {
  return percent(share);
}

export function formatCount(value: number): string {
  return count(value);
}

/**
 * Cost as the viewer may read it. Null is never zero: without `cost:view` it is hidden, and with it
 * the runs recorded no cost (a run before the cost column, or a judge that priced nothing).
 */
export function costWordsOf({
  costUsd,
  canViewCost,
}: {
  costUsd: number | null;
  canViewCost: boolean;
}): { text: string; known: boolean } {
  if (!canViewCost) return { text: "Hidden", known: false };
  if (costUsd === null) return { text: "Not recorded", known: false };
  return {
    text: formatCurrency({ amount: costUsd, currency: "USD", locale: "en-US", precision: "auto" }),
    known: true,
  };
}

/** Why a cost reads as it does, for the hover over "Hidden" or "Not recorded". */
export function costHintOf({ canViewCost }: { canViewCost: boolean }): string {
  return canViewCost
    ? "No cost was recorded for these evaluations."
    : "You need permission to view costs to see what this evaluation costs.";
}

function dayKey({ at, timeZone }: { at: number; timeZone: string }): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The calendar day after `key` ("2026-03-08" to "2026-03-09"), whatever the zone's day length. */
function nextDayKey(key: string): string {
  return Temporal.PlainDate.from(key).add({ days: 1 }).toString();
}

/**
 * A moment ahead in the viewer's zone: the time when it is later today, "tomorrow" when it is
 * the next calendar day, the date when it is further out.
 */
export function momentAheadOf({
  at,
  now,
  timeZone,
}: {
  at: number;
  now: number;
  timeZone: string;
}): string {
  const day = dayKey({ at, timeZone });
  const today = dayKey({ at: now, timeZone });
  if (day === today) {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
    }).format(at);
  }
  // A midnight cap lands on the next day at 00:00, which still reads as tomorrow.
  if (day === nextDayKey(today)) return "tomorrow";
  return new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short" }).format(at);
}

/** Said beside a test's verdicts while a spent budget skips the evaluation's live runs. */
export function spentBudgetWordsOf({
  stop,
  now,
  timeZone,
}: {
  stop: Readonly<{ name: string; resumesAt: string | null }>;
  now: number;
  timeZone: string;
}): string {
  const until =
    stop.resumesAt === null
      ? "it is raised"
      : momentAheadOf({ at: toEpochMs(stop.resumesAt), now, timeZone });
  return `The budget "${stop.name}" is spent, so live runs are skipped until ${until}.`;
}

/**
 * When an evaluation stopped by its daily cap or a budget runs again; null when that time has
 * passed. A budget that never resets by itself is marked a day at a time, so its skips say it.
 */
export function cappedWordsOf({
  cappedUntil,
  executionMode,
  waitsForRaise,
  topSkipReason,
  now,
  timeZone,
}: {
  cappedUntil: number | null;
  executionMode: string;
  /** Whether only a raise ends the stop; absent where its budget did not say. */
  waitsForRaise?: boolean | undefined;
  /** Why most of its runs were skipped, as stored. */
  topSkipReason?: string | null | undefined;
  now: number;
  timeZone: string;
}): string | null {
  // No cap or budget stops a guardrail (ADR-275), so it never reads as stopped.
  if (executionMode === "AS_GUARDRAIL") return null;
  if (cappedUntil === null || cappedUntil <= now) return null;
  if (waitsForRaise ?? skipWaitsForRaise(topSkipReason))
    return "Stopped until the budget is raised";
  return `Stopped until ${momentAheadOf({ at: cappedUntil, now, timeZone })}`;
}

export const RESULT_WINDOWS = [
  { value: "24h", label: "24 hours", days: 1 },
  { value: "7d", label: "7 days", days: 7 },
  { value: "30d", label: "30 days", days: 30 },
  { value: "90d", label: "90 days", days: 90 },
  { value: "365d", label: "1 year", days: 365 },
] as const;

export type ResultWindowValue = (typeof RESULT_WINDOWS)[number]["value"];

export const DEFAULT_RESULT_WINDOW: ResultWindowValue = "7d";

export function isResultWindowValue(value: string): value is ResultWindowValue {
  return RESULT_WINDOWS.some((window) => window.value === value);
}

/** The window's bounds up to now: `start` inclusive, `end` exclusive, a minute past now. */
export function windowBoundsOf({ window, now }: { window: ResultWindowValue; now: number }): {
  start: number;
  end: number;
} {
  const days = RESULT_WINDOWS.find((one) => one.value === window)?.days ?? 7;
  const end = Math.ceil((now + 1) / 60_000) * 60_000;
  return { start: end - days * DAY_MS, end };
}

/** The window a link names with `startDate` and `endDate`, as an alert's does, when readable. */
export function linkedWindowOf(
  query: Readonly<Record<string, string | undefined>>,
): { start: number; end: number } | undefined {
  const start = epochMsOf(query.startDate);
  const end = epochMsOf(query.endDate);
  if (start === undefined || end === undefined || start < 0 || start >= end) return undefined;
  if (end - start > ONLINE_EVALUATION_RESULTS_MAX_WINDOW_DAYS * DAY_MS) return undefined;
  return { start, end };
}

function epochMsOf(iso: string | undefined): number | undefined {
  if (!iso) return undefined;
  try {
    return Temporal.Instant.from(iso).epochMilliseconds;
  } catch {
    return undefined;
  }
}

/**
 * Each bucket's label; buckets that read the same local time (the repeated hour when clocks go
 * back) also name their offset, so no two buckets share a point on the chart.
 */
export function bucketLabelsOf({
  starts,
  granularity,
  timeZone,
}: {
  starts: readonly number[];
  granularity: "hour" | "day" | "week";
  timeZone: string;
}): ReadonlyMap<number, string> {
  const unique = [...new Set(starts)];
  const plain = new Map(
    unique.map((start) => [start, bucketLabelOf({ start, granularity, timeZone })]),
  );
  const counts = new Map<string, number>();
  for (const label of plain.values()) counts.set(label, (counts.get(label) ?? 0) + 1);
  const offset = new Intl.DateTimeFormat("en-GB", { timeZone, timeZoneName: "shortOffset" });
  return new Map(
    unique.map((start) => {
      const label = plain.get(start) ?? "";
      if ((counts.get(label) ?? 0) < 2) return [start, label];
      const zone = offset.formatToParts(start).find((part) => part.type === "timeZoneName");
      return [start, `${label} ${zone?.value ?? ""}`.trim()];
    }),
  );
}

/** A bucket's name on the chart: the hour, the day or the week it starts. */
export function bucketLabelOf({
  start,
  granularity,
  timeZone,
}: {
  start: number;
  granularity: "hour" | "day" | "week";
  timeZone: string;
}): string {
  if (granularity === "hour") {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
    }).format(start);
  }
  const day = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: granularity === "day" ? "short" : undefined,
    day: "numeric",
    month: "short",
  }).format(start);
  return granularity === "week" ? `Week of ${day}` : day;
}

/** A version's name: "v8", or "Unversioned" for runs that recorded none. */
export function versionNameOf(version: number | null): string {
  return version === null ? "Unversioned" : `v${version}`;
}

/** A moment as the version table shows it: "7 Dec, 14:05". */
export function momentOf({ at, timeZone }: { at: number; timeZone: string }): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);
}
