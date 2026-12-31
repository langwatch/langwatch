import { makeRequest } from "./langwatch-api.ts";

export interface MonitorEndRule {
  onEndedAttribute: boolean;
  alsoEndsWhen: string | null;
  quietMinutes: number | null;
}

export interface MonitorSchedule {
  cron: string;
  timezone: string;
  windowDays?: number;
}

/** One "Only when" condition; a match must meet all of them. */
export interface MonitorPrecondition {
  field: string;
  rule: "is" | "contains" | "not_contains" | "matches_regex";
  value: string;
  key?: string;
  subkey?: string;
}

/** The query fields of an online evaluation; absent where the project does not have them. */
export interface MonitorQueryFields {
  query?: string | null;
  endRule?: MonitorEndRule | null;
  schedule?: MonitorSchedule | null;
  dailyCapUsd?: number | null;
  evaluatorLabel?: string | null;
}

export interface MonitorSummary extends MonitorQueryFields {
  id: string;
  name: string;
  slug: string;
  checkType: string;
  enabled: boolean;
  executionMode: string;
  sample: number;
  level: string;
  evaluatorId: string | null;
  preconditions: MonitorPrecondition[] | null;
  parameters: unknown;
  mappings: unknown;
  threadIdleTimeout: number | null;
  createdAt: string;
  updatedAt: string;
  platformUrl?: string;
}

export interface MonitorQueryIssue {
  field: string;
  code: string;
  message: string;
  at?: { line: number; column: number };
}

interface MonitorEstimateEngine {
  kind: string;
  model?: string;
  prompt?: string;
  questions?: number;
}

/** The query the online evaluation editor starts with at a level, and what an evaluator reads. */
export interface MonitorQueryDefaults {
  level: string;
  isAvailable: boolean;
  query: string;
  variables: string[];
  endRule: MonitorEndRule | null;
  evaluator: {
    checkType: string;
    variables: string[];
    needsAll: boolean;
    missingVariables: string[];
    engine: MonitorEstimateEngine;
  } | null;
}

export type MonitorQueryDescription =
  | {
      valid: true;
      matchPlan: { variables: { name: string }[] };
      deterministicIssues?: MonitorQueryIssue[];
    }
  | { valid: false; issues: MonitorQueryIssue[] };

interface MonitorDailyFigure {
  perDay: number;
  isAtLeast: boolean;
}

export type MonitorEstimate =
  | {
      valid: true;
      window: { days: number };
      traces: MonitorDailyFigure;
      matched: MonitorDailyFigure;
      /** What `matched` counts; absent from an older LangWatch. */
      matchedUnit?: "trace" | "conversation";
      calls: MonitorDailyFigure;
      costPerDayUsd: number | null;
      /** How the cost was priced; absent from an older LangWatch. */
      pricing?: { basis: string; detail?: string };
    }
  | { valid: false; issues: MonitorQueryIssue[] };

export async function getMonitorDefaults(params: {
  level: string;
  evaluatorId?: string;
}): Promise<MonitorQueryDefaults> {
  const search = new URLSearchParams({ level: params.level });
  if (params.evaluatorId) search.set("evaluatorId", params.evaluatorId);
  return makeRequest(
    "GET",
    `/api/v1/monitors/defaults?${search.toString()}`,
  ) as Promise<MonitorQueryDefaults>;
}

export async function describeMonitorQuery(body: {
  level: string;
  query: string;
  endRule?: MonitorEndRule;
  schedule?: MonitorSchedule;
}): Promise<MonitorQueryDescription> {
  return makeRequest(
    "POST",
    "/api/v1/monitors/describe-query",
    body,
  ) as Promise<MonitorQueryDescription>;
}

export async function estimateMonitor(body: {
  level: string;
  query: string;
  sample?: number;
  engine: MonitorEstimateEngine;
  preconditions?: MonitorPrecondition[];
}): Promise<MonitorEstimate> {
  return makeRequest("POST", "/api/v1/monitors/estimate", body) as Promise<MonitorEstimate>;
}

export interface MonitorResultTotals {
  runs: number;
  errors: number;
  skipped: number;
  passed: number;
  /** Runs that answered pass or fail. */
  passCount: number;
  passRate: number | null;
  scoreCount: number;
  meanScore: number | null;
  labels: { label: string; share: number }[];
  costUsd: number | null;
}

export type MonitorResultMetric = "pass_rate" | "score" | "label" | null;

/** What an answer left out for this key; each is absent when nothing is hidden. */
interface MonitorHiddenFields {
  contentHidden?: true;
  costHidden?: true;
}

export interface MonitorResultsSummaries extends MonitorHiddenFields {
  evaluations: { monitorId: string; metric: MonitorResultMetric; totals: MonitorResultTotals }[];
}

export interface MonitorResults extends MonitorHiddenFields {
  metric: MonitorResultMetric;
  totals: MonitorResultTotals;
  versions: { version: number | null; totals: MonitorResultTotals }[];
  failureReasons?: { status: "error" | "skipped"; message: string; count: number }[];
  lateTraces?: number;
}

export interface MonitorLatestResult {
  traceId: string;
  traceName: string | null;
  occurredAt: number;
  status: "processed" | "error" | "skipped";
  passed: boolean | null;
  score: number | null;
  label: string | null;
  details: string | null;
}

export interface MonitorBatch {
  periodStart: number;
  periodEnd: number;
  status: string;
  matched: number;
  sent: number;
  judged: number;
  capped: number;
  skipped: number;
  failed: number;
  error: string | null;
  resultsGone?: boolean;
}

export interface MonitorTopics {
  totalItems: number;
  topics: {
    name: string;
    items: number;
    share: number;
    resolved: { share: number; passed: number; judged: number } | null;
  }[];
  outcome: { monitorId: string; name: string } | null;
  outcomes: { monitorId: string; name: string }[];
}

/** The evaluator a test runs, in place of the saved online evaluation's own. */
interface MonitorTestJudge {
  monitorId?: string;
  evaluatorId?: string;
  evaluatorLabel?: string;
  evaluatorVersion?: number;
  evaluator?: { evaluatorType: string; settings?: Record<string, unknown> };
}

export interface MonitorPreviewBody extends MonitorTestJudge {
  query?: string;
  level?: string;
  schedule?: MonitorSchedule;
  preconditions?: MonitorPrecondition[];
  limit?: number;
  window?: { days: number };
}

export interface MonitorTestBody extends MonitorPreviewBody {
  limitUsd?: number;
  traceIds?: string[];
  conversationIds?: string[];
}

export interface MonitorDatasetBacktestBody extends MonitorTestJudge {
  datasetId: string;
  columns: Record<string, string>;
  expectedColumn?: string;
  limitUsd?: number;
  limit?: number;
}

export interface MonitorPreview {
  traces: { traceId: string; conversationId?: string; variables: Record<string, unknown> }[];
  hasMore: boolean;
  cutToDays: number | null;
  /** How many matches the conditions were checked on, when not on all of them. */
  checkedMatches?: number;
  contentHidden?: true;
}

export type MonitorVerdict = Pick<MonitorLatestResult, "status" | "passed" | "score" | "label">;

type MonitorTestVerdict = MonitorVerdict & { details: string | null; costUsd: number | null };

/** What a test spent; a cost that could not be read is unknown, never zero. */
export interface MonitorTestSpending {
  limitUsd: number | null;
  totalCostUsd: number | null;
  judgeCalls: number;
  unknownCostCalls: number;
  stoppedAtLimit: boolean;
  hasLateCosts: boolean;
  contentHidden?: true;
}

export interface MonitorTestResult extends MonitorTestSpending {
  traces: (MonitorTestVerdict & { traceId: string })[];
}

export interface MonitorBacktest extends MonitorTestSpending {
  rows: (MonitorTestVerdict & {
    traceId: string;
    previous: MonitorVerdict | null;
    agrees: boolean | null;
  })[];
  agreement: { matched: number; compared: number };
}

export interface MonitorDatasetBacktest extends MonitorTestSpending {
  rows: (MonitorTestVerdict & {
    rowId: string;
    expected: string | null;
    agrees: boolean | null;
  })[];
  agreement: { matched: number; compared: number };
}

export async function previewMonitor(body: MonitorPreviewBody): Promise<MonitorPreview> {
  return makeRequest("POST", "/api/v1/monitors/preview-traces", body) as Promise<MonitorPreview>;
}

/**
 * Paid: sent once, because a request sent again is judged and paid again. A paid run ends its new
 * judge calls once `signal` closes the request.
 */
export async function testMonitor(
  body: MonitorTestBody,
  signal?: AbortSignal,
): Promise<MonitorTestResult> {
  return makeRequest("POST", "/api/v1/monitors/test", body, {
    signal,
  }) as Promise<MonitorTestResult>;
}

export async function backtestMonitor(
  body: MonitorTestBody,
  signal?: AbortSignal,
): Promise<MonitorBacktest> {
  return makeRequest("POST", "/api/v1/monitors/backtest", body, {
    signal,
  }) as Promise<MonitorBacktest>;
}

export async function backtestMonitorOnDataset(
  body: MonitorDatasetBacktestBody,
  signal?: AbortSignal,
): Promise<MonitorDatasetBacktest> {
  return makeRequest("POST", "/api/v1/monitors/backtest/dataset", body, {
    signal,
  }) as Promise<MonitorDatasetBacktest>;
}

/** One read of an online evaluation, with the query parameters that are set. */
function readOfMonitor({
  id,
  read,
  params,
}: {
  id: string;
  read: "results" | "results/latest" | "batches" | "topics";
  params: Record<string, string | number | boolean | undefined>;
}): Promise<unknown> {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) search.set(name, String(value));
  }
  const query = search.size > 0 ? `?${search.toString()}` : "";
  return makeRequest("GET", `/api/v1/monitors/${encodeURIComponent(id)}/${read}${query}`);
}

export async function getMonitorResultsSummary(): Promise<MonitorResultsSummaries> {
  return makeRequest("GET", "/api/v1/monitors/results/summary") as Promise<MonitorResultsSummaries>;
}

export async function getMonitorResults({
  id,
  ...params
}: {
  id: string;
  days?: number;
}): Promise<MonitorResults> {
  return readOfMonitor({ id, read: "results", params }) as Promise<MonitorResults>;
}

export async function getMonitorLatestResults({
  id,
  ...params
}: {
  id: string;
  days?: number;
  limit?: number;
  failed?: boolean;
}): Promise<{ results: MonitorLatestResult[]; contentHidden?: true }> {
  return readOfMonitor({ id, read: "results/latest", params }) as Promise<{
    results: MonitorLatestResult[];
    contentHidden?: true;
  }>;
}

export async function getMonitorBatches({
  id,
  ...params
}: {
  id: string;
  limit?: number;
}): Promise<{ batches: MonitorBatch[]; contentHidden?: true }> {
  return readOfMonitor({ id, read: "batches", params }) as Promise<{
    batches: MonitorBatch[];
    contentHidden?: true;
  }>;
}

export async function getMonitorTopics({
  id,
  ...params
}: {
  id: string;
  days?: number;
  outcomeMonitorId?: string;
}): Promise<MonitorTopics> {
  return readOfMonitor({ id, read: "topics", params }) as Promise<MonitorTopics>;
}

/** The tool spans of the last 7 days, which a template judging one tool can be pointed at. */
export async function listTemplateSpanNames(): Promise<{
  names: { name: string; count: number }[];
}> {
  return makeRequest("GET", "/api/v1/monitors/template-span-names") as Promise<{
    names: { name: string; count: number }[];
  }>;
}

export async function applyMonitorTemplates(body: {
  templates: { templateId: string; span?: string }[];
  models?: { llmJudge?: string; decision?: string };
}): Promise<{
  created: { templateId: string; monitorId: string; evaluatorId: string; name: string }[];
}> {
  return makeRequest("POST", "/api/v1/monitors/templates/apply", body) as Promise<{
    created: { templateId: string; monitorId: string; evaluatorId: string; name: string }[];
  }>;
}

export async function listMonitors(): Promise<MonitorSummary[]> {
  return makeRequest("GET", "/api/v1/monitors") as Promise<MonitorSummary[]>;
}

export async function getMonitor(id: string): Promise<MonitorSummary> {
  return makeRequest(
    "GET",
    `/api/v1/monitors/${encodeURIComponent(id)}`,
  ) as Promise<MonitorSummary>;
}

export async function createMonitor(
  data: MonitorQueryFields & {
    name: string;
    checkType: string;
    executionMode?: string;
    sample?: number;
    evaluatorId?: string;
    level?: string;
    enabled?: boolean;
    preconditions?: MonitorPrecondition[];
    parameters?: Record<string, unknown>;
  },
): Promise<MonitorSummary> {
  return makeRequest("POST", "/api/v1/monitors", {
    ...data,
    preconditions: data.preconditions ?? [],
    parameters: data.parameters ?? {},
  }) as Promise<MonitorSummary>;
}

export async function updateMonitor(
  params: MonitorQueryFields & {
    id: string;
    checkType?: string;
    evaluatorId?: string;
    level?: string;
    name?: string;
    enabled?: boolean;
    executionMode?: string;
    sample?: number;
    preconditions?: MonitorPrecondition[];
    parameters?: Record<string, unknown>;
  },
): Promise<MonitorSummary> {
  const { id, ...data } = params;
  return makeRequest(
    "PATCH",
    `/api/v1/monitors/${encodeURIComponent(id)}`,
    data,
  ) as Promise<MonitorSummary>;
}

export async function toggleMonitor(params: {
  id: string;
  enabled: boolean;
}): Promise<{ id: string; enabled: boolean }> {
  return makeRequest("POST", `/api/v1/monitors/${encodeURIComponent(params.id)}/toggle`, {
    enabled: params.enabled,
  }) as Promise<{ id: string; enabled: boolean }>;
}

export async function deleteMonitor(id: string): Promise<{ id: string; deleted: boolean }> {
  return makeRequest("DELETE", `/api/v1/monitors/${encodeURIComponent(id)}`) as Promise<{
    id: string;
    deleted: boolean;
  }>;
}
