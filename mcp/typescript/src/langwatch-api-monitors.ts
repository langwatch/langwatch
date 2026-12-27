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
