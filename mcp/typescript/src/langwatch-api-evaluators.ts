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
export async function getEvaluator(idOrSlug: string): Promise<EvaluatorSummary> {
  return makeRequest(
    "GET",
    `/api/v1/evaluators/${encodeURIComponent(idOrSlug)}`,
  ) as Promise<EvaluatorSummary>;
}

/** Creates a new evaluator. */
export async function createEvaluator(data: {
  name: string;
  type?: "evaluator" | "code" | "workflow";
  config: Record<string, unknown>;
  workflowId?: string;
  failOn?: string[];
}): Promise<EvaluatorSummary> {
  return makeRequest("POST", "/api/v1/evaluators", data) as Promise<EvaluatorSummary>;
}

/** Updates an existing evaluator. */
export async function updateEvaluator(params: {
  id: string;
  name?: string;
  config?: Record<string, unknown>;
  failOn?: string[] | null;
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
export async function testEvaluator(body: EvaluatorTestBody): Promise<MonitorDatasetBacktest> {
  return makeRequest("POST", "/api/v1/evaluators/test", body) as Promise<MonitorDatasetBacktest>;
}
