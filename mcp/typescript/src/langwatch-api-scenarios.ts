import { makeRequest } from "./langwatch-api.ts";
import type { ScenarioFieldValues } from "./schemas/suite-fields.ts";
import type { ModelWarnings } from "./tools/model-warnings.ts";

// --- Scenario types ---

export interface ScenarioSummary extends ModelWarnings {
  id: string;
  name: string;
  situation: string;
  criteria: string[];
  labels: string[];
  /** The test suite this scenario is filed in, null when it is unfiled. */
  testSuiteId?: string | null;
  /** The scenario's value for each field its test suite declares. */
  fields?: ScenarioFieldValues;
}

export interface ScenarioArchiveResponse {
  id: string;
  archived: boolean;
}

// --- Scenario API functions ---

/** Lists all scenarios in the project. */
export async function listScenarios(): Promise<ScenarioSummary[]> {
  return makeRequest("GET", "/api/v1/scenarios") as Promise<ScenarioSummary[]>;
}

/** Retrieves a single scenario by ID. */
export async function getScenario(id: string): Promise<ScenarioSummary> {
  return makeRequest(
    "GET",
    `/api/v1/scenarios/${encodeURIComponent(id)}`,
  ) as Promise<ScenarioSummary>;
}

/** Creates a new scenario. */
export async function createScenario(data: {
  name: string;
  situation: string;
  criteria?: string[];
  labels?: string[];
  testSuiteId?: string | null;
  fields?: ScenarioFieldValues;
}): Promise<ScenarioSummary> {
  return makeRequest("POST", "/api/v1/scenarios", data) as Promise<ScenarioSummary>;
}

/** Updates an existing scenario. */
export async function updateScenario(params: {
  id: string;
  name?: string;
  situation?: string;
  criteria?: string[];
  labels?: string[];
  testSuiteId?: string | null;
  fields?: ScenarioFieldValues;
}): Promise<ScenarioSummary> {
  const { id, ...data } = params;
  return makeRequest(
    "PUT",
    `/api/v1/scenarios/${encodeURIComponent(id)}`,
    data,
  ) as Promise<ScenarioSummary>;
}

/** Archives (soft-deletes) a scenario. */
export async function archiveScenario(id: string): Promise<ScenarioArchiveResponse> {
  return makeRequest(
    "DELETE",
    `/api/v1/scenarios/${encodeURIComponent(id)}`,
  ) as Promise<ScenarioArchiveResponse>;
}
