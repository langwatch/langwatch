import {
  type ScenarioApi,
  ScenarioRunStatus,
  simulationRunDataSchema,
  Verdict,
} from "@langwatch/scenario-contract";
import { type Suite, suiteSchema, type SuiteApi } from "@langwatch/suite-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

const { canaryLog } = vi.hoisted(() => ({
  canaryLog: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// The name is spelled inline because a `vi.mock` factory is hoisted above any const.
vi.mock("@langwatch/observability", async () => {
  const actual = await vi.importActual<typeof observabilityModule>("@langwatch/observability");
  return {
    ...actual,
    createLogger: (name: string) =>
      name === "langwatch:scenario-canary" ? canaryLog : actual.createLogger(name),
  };
});

import type * as observabilityModule from "@langwatch/observability";

import { type CanaryClock, ScenarioCanaryService } from "../scenario-canary.service.ts";

const PROJECT = "project-1";

function runPlan(overrides: Partial<Suite> = {}): Suite {
  return suiteSchema.parse({
    id: "plan-1",
    projectId: PROJECT,
    name: "Canary",
    slug: "canary",
    kind: "run_plan",
    description: null,
    scenarioIds: ["scenario-1"],
    scope: null,
    targets: [{ type: "prompt", referenceId: "prompt-1" }],
    repeatCount: 1,
    labels: [],
    simulatorModel: null,
    judgeModel: null,
    archivedAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  });
}

function runData(status: ScenarioRunStatus, verdict?: Verdict) {
  return simulationRunDataSchema.parse({
    scenarioId: "scenario-1",
    batchRunId: "batch-1",
    scenarioRunId: "run-1",
    status,
    results: verdict ? { verdict, metCriteria: [], unmetCriteria: [] } : null,
    messages: [],
    timestamp: 0,
    durationInMs: 0,
  });
}

function fakeClock(): CanaryClock {
  let now = 0;
  return {
    now: () => now,
    sleep: async (ms) => {
      now += Math.max(ms, 1);
    },
    raceDeadline: async ({ work }) => ({ value: await work }),
  };
}

function canary({
  suites = [runPlan()],
  reads,
  onRead = () => undefined,
}: {
  suites?: Suite[];
  reads: ReturnType<typeof runData>[];
  onRead?: (count: number) => void;
}) {
  let launched = 0;
  const launchRun = vi.fn(async (input: { setId?: string }) => ({
    scheduled: true as const,
    setId: input.setId ?? "on-platform",
    batchRunId: "batch-1",
    scenarioRunId: `run-${++launched}`,
  }));
  let readCount = 0;
  const findScenarioRunData = vi.fn(async () => {
    onRead(++readCount);
    return reads.shift() ?? null;
  });
  const scenarios = createApiFixture<ScenarioApi>({ launchRun, findScenarioRunData });
  const suiteApi = createApiFixture<SuiteApi>({
    listByIds: async ({ ids }) => suites.filter((suite) => ids.includes(suite.id)),
    list: async () => suites,
  });
  const service = ScenarioCanaryService.create({
    peers: { scenarios, suites: suiteApi },
    clock: fakeClock(),
  });
  return { service, launchRun, findScenarioRunData };
}

describe("ScenarioCanaryService", () => {
  describe("given a canary run is being polled", () => {
    describe("when its request's signal aborts", () => {
      /** @scenario "A canary whose request ends stops polling and is not reported as a failure" */
      it("stops polling, launches no retry and reports interrupted", async () => {
        const request = new AbortController();
        const { service, launchRun, findScenarioRunData } = canary({
          reads: [runData(ScenarioRunStatus.RUNNING), runData(ScenarioRunStatus.RUNNING)],
          onRead: () => request.abort(),
        });

        const result = await service.run({
          projectId: PROJECT,
          runPlanId: "plan-1",
          actor: undefined,
          signal: request.signal,
        });

        expect(result).toMatchObject({ healthy: false, reason: "interrupted" });
        expect(launchRun).toHaveBeenCalledTimes(1);
        expect(findScenarioRunData).toHaveBeenCalledTimes(1);
      });

      /** @scenario "A canary whose request ends stops polling and is not reported as a failure" */
      it("reports interrupted, not run_failed, when the peer it polls has closed", async () => {
        const request = new AbortController();
        const { service, launchRun } = canary({
          reads: [],
          onRead: () => {
            request.abort();
            throw new Error(
              'Feature API "scenario" cannot be accessed while the process is closed.',
            );
          },
        });

        const result = await service.run({
          projectId: PROJECT,
          runPlanId: "plan-1",
          actor: undefined,
          signal: request.signal,
        });

        expect(result).toMatchObject({ healthy: false, reason: "interrupted" });
        expect(launchRun).toHaveBeenCalledTimes(1);
      });

      /** @scenario "A canary whose request ends stops polling and is not reported as a failure" */
      it("logs a warning and no error", async () => {
        canaryLog.warn.mockClear();
        canaryLog.error.mockClear();
        const request = new AbortController();
        const { service } = canary({
          reads: [],
          onRead: () => {
            request.abort();
            throw new Error(
              'Feature API "scenario" cannot be accessed while the process is closed.',
            );
          },
        });

        await service.run({
          projectId: PROJECT,
          runPlanId: "plan-1",
          actor: undefined,
          signal: request.signal,
        });

        expect(canaryLog.warn).toHaveBeenCalledWith(
          expect.anything(),
          "Scenario canary stopped: its request ended",
        );
        expect(canaryLog.error).not.toHaveBeenCalled();
      });
    });

    describe("when its request ends while a read is still pending", () => {
      /** @scenario "A canary whose request ends stops polling and is not reported as a failure" */
      it("stops waiting on the read and reports interrupted", async () => {
        const request = new AbortController();
        const launchRun = vi.fn(async () => ({
          scheduled: true as const,
          setId: "on-platform",
          batchRunId: "batch-1",
          scenarioRunId: "run-1",
        }));
        const findScenarioRunData = vi.fn(() => {
          request.abort();
          return new Promise<never>(() => undefined);
        });
        const service = ScenarioCanaryService.create({
          peers: {
            scenarios: createApiFixture<ScenarioApi>({ launchRun, findScenarioRunData }),
            suites: createApiFixture<SuiteApi>({
              listByIds: async () => [runPlan()],
              list: async () => [runPlan()],
            }),
          },
          clock: fakeClock(),
        });

        const result = await service.run({
          projectId: PROJECT,
          runPlanId: "plan-1",
          actor: undefined,
          signal: request.signal,
        });

        expect(result).toMatchObject({ healthy: false, reason: "interrupted" });
        expect(launchRun).toHaveBeenCalledTimes(1);
      });
    });

    describe("when its request ends while the run plan is being looked up", () => {
      /** @scenario "A canary whose request ends stops polling and is not reported as a failure" */
      it("reports interrupted, not run_failed, and launches no run", async () => {
        const request = new AbortController();
        const launchRun = vi.fn();
        const service = ScenarioCanaryService.create({
          peers: {
            scenarios: createApiFixture<ScenarioApi>({ launchRun }),
            suites: createApiFixture<SuiteApi>({
              listByIds: () => {
                request.abort();
                return new Promise<never>(() => undefined);
              },
            }),
          },
          clock: fakeClock(),
        });

        const result = await service.run({
          projectId: PROJECT,
          runPlanId: "plan-1",
          actor: undefined,
          signal: request.signal,
        });

        expect(result).toMatchObject({ healthy: false, reason: "interrupted" });
        expect(launchRun).not.toHaveBeenCalled();
      });
    });

    describe("when its request ended before the run was launched", () => {
      /** @scenario "A canary whose request ends stops polling and is not reported as a failure" */
      it("launches no run", async () => {
        const request = new AbortController();
        request.abort();
        const { service, launchRun } = canary({ reads: [] });

        const result = await service.run({
          projectId: PROJECT,
          runPlanId: "plan-1",
          actor: undefined,
          signal: request.signal,
        });

        expect(result).toMatchObject({ healthy: false, reason: "interrupted" });
        expect(launchRun).not.toHaveBeenCalled();
      });
    });
  });

  /** @scenario "The scenario canary reports healthy when the judged run succeeds" */
  it("reports healthy once the run is terminal and judged a success", async () => {
    const { service, launchRun } = canary({
      reads: [
        runData(ScenarioRunStatus.RUNNING),
        runData(ScenarioRunStatus.SUCCESS, Verdict.SUCCESS),
      ],
    });

    const result = await service.run({ projectId: PROJECT, runPlanId: "plan-1", actor: undefined });

    expect(result).toMatchObject({ healthy: true });
    expect(launchRun).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: undefined,
        note: "scenario canary health check",
      }),
    );
  });

  /** @scenario "The scenario canary retries once after an unhealthy first run" */
  it("launches a second run when the first fails, and reports the second", async () => {
    const { service, launchRun } = canary({
      reads: [
        runData(ScenarioRunStatus.ERROR),
        runData(ScenarioRunStatus.SUCCESS, Verdict.SUCCESS),
      ],
    });

    const result = await service.run({ projectId: PROJECT, runPlanId: "plan-1", actor: undefined });

    expect(result).toMatchObject({ healthy: true });
    expect(launchRun).toHaveBeenCalledTimes(2);
  });

  /** @scenario "The scenario canary reports judge_failed when a successful run carries no verdict" */
  it("reports judge_failed for a successful run without a verdict", async () => {
    const { service } = canary({
      reads: [runData(ScenarioRunStatus.SUCCESS), runData(ScenarioRunStatus.SUCCESS)],
    });

    const result = await service.run({ projectId: PROJECT, runPlanId: "plan-1", actor: undefined });

    expect(result).toMatchObject({ healthy: false, reason: "judge_failed" });
  });

  /** @scenario "The scenario canary reports timeout when the run never settles" */
  it("reports timeout when no terminal status arrives within the budget", async () => {
    const { service } = canary({ reads: [] });

    const result = await service.run({ projectId: PROJECT, runPlanId: "plan-1", actor: undefined });

    expect(result).toMatchObject({ healthy: false, reason: "timeout" });
  });

  /** @scenario "A run plan that names more than one scenario launches nothing" */
  it("reports run_failed without launching for a plan with two scenarios", async () => {
    const { service, launchRun } = canary({
      suites: [runPlan({ scenarioIds: ["a", "b"] })],
      reads: [],
    });

    const result = await service.run({ projectId: PROJECT, runPlanId: "plan-1", actor: undefined });

    expect(result).toEqual({ healthy: false, reason: "run_failed", durationMs: 0 });
    expect(launchRun).not.toHaveBeenCalled();
  });

  /** @scenario "The scenario canary finds a run plan by its slug" */
  it("resolves a run plan named by its slug", async () => {
    const { service } = canary({
      reads: [runData(ScenarioRunStatus.SUCCESS, Verdict.SUCCESS)],
    });

    const result = await service.run({ projectId: PROJECT, runPlanId: "canary", actor: undefined });

    expect(result).toMatchObject({ healthy: true });
  });

  /** @scenario "A second probe of the same run plan while one is in flight is told busy" */
  it("answers busy to a concurrent probe of the same plan", async () => {
    const { service } = canary({
      reads: [runData(ScenarioRunStatus.SUCCESS, Verdict.SUCCESS)],
    });

    const [first, second] = await Promise.all([
      service.run({ projectId: PROJECT, runPlanId: "plan-1", actor: undefined }),
      service.run({ projectId: PROJECT, runPlanId: "canary", actor: undefined }),
    ]);

    expect(first).toMatchObject({ healthy: true });
    expect(second).toEqual({ busy: true });
  });
});
