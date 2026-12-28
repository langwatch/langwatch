/** @see specs/observability/ai-error-content.feature */
import type * as observability from "@langwatch/observability";
import type {
  ScenarioExecutionPrefetchResult,
  ScenarioExecutionService,
} from "@langwatch/scenario-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

const line = vi.hoisted(() => vi.fn());

vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof observability>();
  const createLogger: typeof actual.createLogger = (...args) => {
    const logger = actual.createLogger(...args);
    return Object.assign(logger, { info: line, warn: line, error: line, child: () => logger });
  };
  return { ...actual, createLogger };
});

import type { ScenarioChildChoiceService } from "../../features/child/services/scenario-child-choice.service.ts";
import { ScenarioExecutionPoolService } from "../scenario-execution-pool.service.ts";
import { ScenarioProcessorService } from "../scenario-processor.service.ts";

const target = { type: "http", referenceId: "agent-1" } as const;
const run = { projectId: "project-1", scenarioId: "scenario-1", setId: "set-1", batchRunId: "b-1" };

const prefetched: ScenarioExecutionPrefetchResult = {
  success: true,
  resolvedModels: null,
  telemetry: { endpoint: "https://app.example.test", apiKey: "test-key" },
  data: {
    context: run,
    scenario: { id: "scenario-1", name: "Refund", situation: "Asks", criteria: [], labels: [] },
    parameters: {},
    adapterData: {
      type: "http",
      agentId: "agent-1",
      url: "https://agent.example.test",
      method: "POST",
      headers: [],
      secrets: {},
    },
    simulatorModelParams: { model: "openai/simulator", api_key: "test-key" },
    judgeModelParams: { model: "openai/judge", api_key: "test-key" },
    nlpServiceUrl: "http://nlp.example.test",
    target,
  },
};

describe("given a scenario run whose agent refuses", () => {
  describe("when the child reports the failure", () => {
    /** @scenario "A failed scenario run is logged by its error's code and status" */
    it("logs the code, status and length, and keeps the sentence on the run", async () => {
      const error = "HTTP 503: zq7marka said the agent";
      const execution = createApiFixture<ScenarioExecutionService>();
      const finishUnsuccessfulRun = vi.fn().mockResolvedValue(undefined);
      execution.finishUnsuccessfulRun = finishUnsuccessfulRun;
      execution.prepare = () => ({
        childEnvironment: Promise.resolve(null),
        result: Promise.resolve(prefetched),
      });
      const childProcesses = createApiFixture<ScenarioChildChoiceService>();
      childProcesses.start = vi.fn().mockReturnValue({
        execute: () => Promise.resolve({ success: false, error }),
        abort: () => Promise.resolve(),
      });
      const processor = ScenarioProcessorService.create({
        execution,
        childProcesses,
        pool: ScenarioExecutionPoolService.create({ concurrency: 1 }),
        cancellations: { subscribe: async () => async () => {} },
        metrics: { started: () => {}, completed: () => {}, failed: () => {} },
        batchStops: { isStopped: () => Promise.resolve(false) },
      });

      await processor.execute({ ...run, scenarioRunId: "run-1", target });

      const written = line.mock.calls.find(([, text]) => String(text).includes("with failure"));
      expect(written?.[0]).toMatchObject({
        success: false,
        errorCode: expect.stringMatching(/^[a-z_]+$/),
        httpStatus: 503,
        errorLength: error.length,
      });
      expect(JSON.stringify(line.mock.calls)).not.toContain("zq7marka");
      expect(finishUnsuccessfulRun).toHaveBeenCalledWith(expect.objectContaining({ error }));
    });
  });
});
