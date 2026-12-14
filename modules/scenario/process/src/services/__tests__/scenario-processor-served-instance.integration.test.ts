/**
 * Processor path for succeeded job end-to-end: pool spawns child, child writes result
 * line to stdout, parent parses and records it. Child is real node script.
 * @see specs/scenarios/served-agent-instance-on-runs.feature
 */
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ScenarioExecutionService } from "@langwatch/scenario-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { beforeEach, describe, expect, it, vi } from "vitest";

const childScript = vi.hoisted(() => ({ current: "" }));
vi.mock("../../channels/scenario-child.spawn.channel.ts", () => ({
  ScenarioChildSpawn: {
    create: () => ({
      resolve: () => ({
        command: process.execPath,
        args: ["-e", childScript.current],
      }),
    }),
  },
}));

import type {
  CancellationSubscriber,
  ScenarioProcessorServiceMetrics,
} from "../../app/scenario.app.ts";
import { GoScenarioChildChannel } from "../../channels/scenario-child.go.channel.ts";
import {
  NodeScenarioChildChannel,
  type ScenarioChildProcessConfig,
} from "../../channels/scenario-child.node.channel.ts";
import { ScenarioChildChoiceService } from "../../features/child/services/scenario-child-choice.service.ts";
import { VoiceNonceRegistryService } from "../../features/voice/services/voice-nonce-registry.service.ts";
import { MemoryVoiceNonceRepository } from "../../repositories/memory/memory.voice-nonce.repository.ts";
import { ScenarioExecutionPoolService } from "../scenario-execution-pool.service.ts";
import type { ExecutionJobData } from "../scenario-execution-pool.service.ts";
import { ScenarioProcessorService } from "../scenario-processor.service.ts";

const JOB: ExecutionJobData = {
  projectId: "proj_served",
  scenarioId: "scen_served",
  setId: "set_served",
  batchRunId: "batch_served",
  scenarioRunId: "scenariorun_served",
  target: { type: "connected", referenceId: "agent_served" },
};

class SilentCancellations implements CancellationSubscriber {
  subscribe(): Promise<() => Promise<void>> {
    return Promise.resolve(async () => {});
  }
}

class SilentMetrics implements ScenarioProcessorServiceMetrics {
  started(): void {}
  completed(): void {}
  failed(): void {}
}

/** A child that logs the way the runner does, writes its result line last, and exits. */
function childThatReports(result: Record<string, unknown>): string {
  return `
    process.stdin.resume();
    process.stdin.on("end", () => {
      console.log("[child] scenario passed");
      console.log(${JSON.stringify(JSON.stringify(result))});
      process.exit(0);
    });
  `;
}

function buildProcessor() {
  const recordAgentInstance = vi.fn().mockResolvedValue(undefined);
  const finishUnsuccessfulRun = vi.fn().mockResolvedValue(undefined);
  const execution = createApiFixture<ScenarioExecutionService>();
  execution.recordAgentInstance = recordAgentInstance;
  execution.finishUnsuccessfulRun = finishUnsuccessfulRun;
  execution.prepare = () =>
    ({
      childEnvironment: Promise.resolve({
        labels: [],
        telemetry: { endpoint: "http://localhost:9", apiKey: "test-key" },
      }),
      result: Promise.resolve({
        success: true,
        data: { scenario: { labels: [] } },
        telemetry: { endpoint: "http://localhost:9", apiKey: "test-key" },
        resolvedModels: null,
      }),
    }) as never;

  const config: ScenarioChildProcessConfig = {
    packageRoot: process.cwd(),
    sourcePath: `${process.cwd()}/src/scenario-child.entrypoint.ts`,
    sourceRoots: [`${process.cwd()}/src`],
    nodeEnv: "test",
    isSaas: false,
    egress: { blockLocal: false, allowedHosts: [] },
    parentEnvironment: { path: process.env.PATH ?? "/usr/bin", home: process.env.HOME ?? "/" },
  };
  const pool = ScenarioExecutionPoolService.create({ concurrency: 1 });
  const processor = ScenarioProcessorService.create({
    execution,
    pool,
    cancellations: new SilentCancellations(),
    childProcesses: ScenarioChildChoiceService.create({
      node: NodeScenarioChildChannel.create({ config }),
      go: GoScenarioChildChannel.create({ config, binaryPath: undefined }),
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
      pool,
      nonces: VoiceNonceRegistryService.create({ nonces: MemoryVoiceNonceRepository.create() }),
      judgeTraces: () => ({
        pin: async () => ({ ok: true }),
        read: async () => ({ status: 200, spans: [] }),
      }),
    }),
    metrics: new SilentMetrics(),
    batchStops: { isStopped: async () => false },
  });

  pool.connect(processor);

  return { processor, pool, recordAgentInstance, finishUnsuccessfulRun };
}

/** Waits for the pool to finish everything it is holding. */
async function drained(pool: ScenarioExecutionPoolService): Promise<void> {
  const deadline = Date.now() + 25_000;
  while (pool.inFlightJobs.length > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  // The close handler records after it deregisters, so give it its own tick.
  await new Promise((resolve) => setTimeout(resolve, 200));
}

describe("given a scenario child that runs to the end", () => {
  beforeEach(() => {
    childScript.current = "";
  });

  describe("when its result line names the instance that served it", () => {
    /** @scenario The processor records the instance off the child's result line */
    it("records that instance on the run once the child exits", async () => {
      childScript.current = childThatReports({
        success: true,
        reasoning: "All criteria met",
        agentInstance: { hostname: "worker-1", label: "blue" },
      });
      const { pool, recordAgentInstance, finishUnsuccessfulRun } = buildProcessor();

      pool.submit(JOB);
      await drained(pool);

      expect(recordAgentInstance).toHaveBeenCalledWith({
        projectId: "proj_served",
        scenarioRunId: "scenariorun_served",
        agentInstance: { hostname: "worker-1", label: "blue" },
      });
      expect(finishUnsuccessfulRun).not.toHaveBeenCalled();
    }, 30_000);
  });

  describe("when its result line names no instance", () => {
    /** @scenario The processor records the instance off the child's result line */
    it("records nothing", async () => {
      childScript.current = childThatReports({ success: true });
      const { pool, recordAgentInstance, finishUnsuccessfulRun } = buildProcessor();

      pool.submit(JOB);
      await drained(pool);

      expect(recordAgentInstance).not.toHaveBeenCalled();
      expect(finishUnsuccessfulRun).not.toHaveBeenCalled();
    }, 30_000);
  });
});
