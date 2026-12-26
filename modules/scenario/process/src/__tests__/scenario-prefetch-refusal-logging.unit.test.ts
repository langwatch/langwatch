/** @see specs/observability/ai-error-content.feature */
import { ApiKeyPermissionDeniedError } from "@langwatch/api-key-contract";
import type * as observability from "@langwatch/observability";
import { AGENT_TEST_SCENARIO_ID, type TargetConfig } from "@langwatch/scenario-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

const warned = vi.hoisted(() => vi.fn());

vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof observability>();
  const createLogger: typeof actual.createLogger = (...args) =>
    Object.assign(actual.createLogger(...args), { warn: warned });
  return { ...actual, createLogger };
});

import { AgentTestPrefetchService } from "../features/prefetch/services/agent-test-prefetch.service.ts";
import {
  createTestScenarioExecutionPrefetcherService,
  type ScenarioPrefetchFixture,
} from "./support/scenario-execution-prefetcher.fixture.ts";

const config = {
  langwatchEndpoint: "http://app:5560",
  nlpServiceUrl: "http://nlp:5561",
  legacyDefaultModel: "openai/gpt-5-mini",
};
const context = {
  projectId: "proj_1",
  scenarioId: "scen_1",
  setId: "set_1",
  batchRunId: "batch_1",
};
const prompt = { id: "prompt_1", prompt: "Help", messages: [], model: "openai/gpt-4" };
const scenario = { id: "scen_1", name: "Refund", situation: "Asks", criteria: [], labels: [] };

const fixture: ScenarioPrefetchFixture = {
  scenarioFetcher: { getById: async () => scenario },
  promptFetcher: { findByIdOrHandle: async () => prompt },
  agentFetcher: { findById: async () => null },
  workflowVersionFetcher: { getLatestDsl: async () => null },
  projectFetcher: {
    findUnique: async () => ({ apiKey: "test-key", team: { organizationId: "org_1" } }),
  },
  modelParamsProvider: {
    prepare: async () => ({
      success: true,
      params: { api_key: "test-key", model: "openai/gpt-4" },
    }),
  },
  modelResolver: { resolve: async () => "openai/gpt-4" },
  projectSecretsFetcher: { getSecrets: async () => ({}) },
  traceWaitBudgetResolver: { resolveTraceWaitTimeoutMs: async () => 30_000 },
  apiKeys: {
    mintRunKey: () => Promise.reject(new ApiKeyPermissionDeniedError("traces:create")),
  },
};

beforeEach(() => warned.mockClear());

describe("given a scenario run that is refused before it starts", () => {
  const target: TargetConfig = { type: "prompt", referenceId: "prompt_1" };

  describe("when nothing but its sentence says why", () => {
    /** @scenario "A run refused before it starts is logged with its cause" */
    it.each([
      ["a secret parameter does not open", { api_token: "not-a-ciphertext" }, "decrypted", Error],
      ["its starter lacks a permission", undefined, "refused", ApiKeyPermissionDeniedError],
    ])("logs the error when %s", async (_why, secretParameters, sentence, type) => {
      const result = await createTestScenarioExecutionPrefetcherService(fixture, config).prefetch({
        context: { ...context, ...(secretParameters ? { secretParameters } : {}) },
        target,
        startedByUserId: "user_1",
      });

      expect(result.success).toBe(false);
      expect(warned).toHaveBeenCalledExactlyOnceWith(
        { projectId: "proj_1", error: expect.any(type) },
        expect.stringContaining(sentence),
      );
    });
  });
});

describe("given an agent test that is refused before it starts", () => {
  describe("when nothing but its sentence says why", () => {
    /** @scenario "A run refused before it starts is logged with its cause" */
    it.each([
      ["prompt", "cannot run against this target", true],
      ["voice", "cannot run against this target", true],
      ["http", "Project fetch failed", false],
      ["http", "Target adapter not found", true],
    ] as const)("logs the target %s with: %s", async (type, sentence, hasProject) => {
      const result = await AgentTestPrefetchService.create({
        workflows: createApiFixture<WorkflowApi>({ hasPerProjectEngines: () => false }),
      }).prefetch({
        context: { ...context, scenarioId: AGENT_TEST_SCENARIO_ID },
        target: { type, referenceId: "target_1" },
        reads: {
          project: async () =>
            hasProject
              ? { success: true, data: { organizationId: "org_1" } }
              : { success: false, error: "Project proj_1 not found" },
          adapter: async () => null,
          agentName: async () => null,
          runKey: async () => "run-key",
          privateEndpointsHeaders: async () => ({}),
        },
        config,
      });

      expect(result.success).toBe(false);
      expect(warned).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ projectId: "proj_1", targetType: type }),
        expect.stringContaining(sentence),
      );
    });
  });
});
