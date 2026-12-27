import type { MonitorDatasetBacktest } from "./langwatch-api-monitors.ts";
import { makeRequest } from "./langwatch-api.ts";

// --- Evaluator types ---

export interface EvaluatorSummary {
  id: string;
  projectId: string;
  name: string;
  slug: string | null;
  type: string;
  config: Record<string, unknown> | null;
  workflowId: string | null;
  copiedFromEvaluatorId: string | null;
  createdAt: string;
  updatedAt: string;
  fields: { identifier: string; type: string; optional?: boolean }[];
  outputFields: { identifier: string; type: string; optional?: boolean }[];
  workflowName?: string;
  workflowIcon?: string;
  /** The judge answers that count as a fail; absent on an older LangWatch. */
  failOn?: string[] | null;
  /** The extra questions and reasons of a decision model judge. */
  decisionAsks?: DecisionAsks | null;
  /** The version read, and where each deploy label points. */
  version?: number | null;
  labels?: { label: string; version: number }[];
}

export type DecisionAsks = Record<string, unknown>;

/** An evaluator that ships with LangWatch, ready to turn on as an online evaluation. */
export interface EvaluatorTemplate {
  id: string;
  name: string;
  question: string;
  level: string;
  span?: { kind: string; example: string } | null;
}

export interface EvaluatorVersionRow {
  version: number;
  commitMessage: string | null;
  createdAt: string;
  labels: string[];
}

// --- Helpers ---

/**
 * Extracts the evaluatorType from an evaluator's config.
 * Centralises the cast so callers don't repeat it.
 */
export function getEvaluatorType(evaluator: Pick<EvaluatorSummary, "config">): string | undefined {
  return (evaluator.config as Record<string, unknown> | null)?.evaluatorType as string | undefined;
}

// --- Evaluator API functions ---

/** Lists all evaluators in the project. */
export async function listEvaluators(): Promise<EvaluatorSummary[]> {
  return makeRequest("GET", "/api/v1/evaluators") as Promise<EvaluatorSummary[]>;
}

/** Retrieves a single evaluator by ID or slug. */
export async function getEvaluator(
  idOrSlug: string,
  { label, version }: { label?: string; version?: number } = {},
): Promise<EvaluatorSummary> {
  const search = new URLSearchParams();
  if (label !== undefined) search.set("label", label);
  if (version !== undefined) search.set("version", String(version));
  const query = search.size > 0 ? `?${search.toString()}` : "";
  return makeRequest(
    "GET",
    `/api/v1/evaluators/${encodeURIComponent(idOrSlug)}${query}`,
  ) as Promise<EvaluatorSummary>;
}

export async function listEvaluatorTemplates(): Promise<EvaluatorTemplate[]> {
  return makeRequest("GET", "/api/v1/evaluators/templates") as Promise<EvaluatorTemplate[]>;
}

/** Every version of the evaluator, newest first, with the labels on each. */
export async function listEvaluatorVersions(id: string): Promise<{ data: EvaluatorVersionRow[] }> {
  return makeRequest("GET", `/api/v1/evaluators/${encodeURIComponent(id)}/versions`) as Promise<{
    data: EvaluatorVersionRow[];
  }>;
}

export async function setEvaluatorLabel(params: {
  id: string;
  label: string;
  version: number;
}): Promise<{ label: string; version: number }> {
  return makeRequest(
    "PUT",
    `/api/v1/evaluators/${encodeURIComponent(params.id)}/labels/${encodeURIComponent(params.label)}`,
    { version: params.version },
  ) as Promise<{ label: string; version: number }>;
}

/**
 * Writes a whole older version back as the newest one. `saved` is false when the evaluator already
 * was that version.
 */
export async function restoreEvaluatorVersion(params: {
  id: string;
  version: number;
  commitMessage?: string;
}): Promise<{ saved: boolean; restoredVersion: number; evaluator: EvaluatorSummary }> {
  const { id, version, commitMessage } = params;
  return makeRequest(
    "POST",
    `/api/v1/evaluators/${encodeURIComponent(id)}/versions/${version}/restore`,
    commitMessage ? { commitMessage } : {},
  ) as Promise<{ saved: boolean; restoredVersion: number; evaluator: EvaluatorSummary }>;
}

/** Creates a new evaluator. */
export async function createEvaluator(data: {
  name: string;
  type?: "evaluator" | "code" | "workflow";
  config: Record<string, unknown>;
  workflowId?: string;
  failOn?: string[];
  decisionAsks?: DecisionAsks;
}): Promise<EvaluatorSummary> {
  return makeRequest("POST", "/api/v1/evaluators", data) as Promise<EvaluatorSummary>;
}

/** Updates an existing evaluator. */
export async function updateEvaluator(params: {
  id: string;
  name?: string;
  config?: Record<string, unknown>;
  failOn?: string[] | null;
  decisionAsks?: DecisionAsks | null;
  commitMessage?: string;
}): Promise<EvaluatorSummary> {
  const { id, ...data } = params;
  return makeRequest(
    "PUT",
    `/api/v1/evaluators/${encodeURIComponent(id)}`,
    data,
  ) as Promise<EvaluatorSummary>;
}

/** Archives (soft-deletes) an evaluator. */
export async function deleteEvaluator(idOrSlug: string): Promise<{ success: boolean }> {
  return makeRequest("DELETE", `/api/v1/evaluators/${encodeURIComponent(idOrSlug)}`) as Promise<{
    success: boolean;
  }>;
}

export interface EvaluatorTestBody {
  evaluatorId?: string;
  evaluatorLabel?: string;
  evaluatorVersion?: number;
  evaluator?: { evaluatorType: string; settings?: Record<string, unknown> };
  rows: { id?: string; variables: Record<string, unknown>; expected?: string }[];
  limitUsd?: number;
}

/** Judges the rows. Paid: sent once, because a request sent again is judged and paid again. */
export async function testEvaluator(
  body: EvaluatorTestBody,
  signal?: AbortSignal,
): Promise<MonitorDatasetBacktest> {
  return makeRequest("POST", "/api/v1/evaluators/test", body, {
    signal,
  }) as Promise<MonitorDatasetBacktest>;
}
