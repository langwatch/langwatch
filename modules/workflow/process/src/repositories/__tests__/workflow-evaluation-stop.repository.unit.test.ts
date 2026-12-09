/**
 * Both stop stores answer the same: a stop is seen for its own project's run only.
 * @see specs/nlp-go/studio-evaluation-run.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryWorkflowEvaluationStopRepository } from "../memory/memory.workflow-evaluation-stop.repository.ts";
import {
  RedisWorkflowEvaluationStopRepository,
  type WorkflowEvaluationStopRedis,
} from "../redis/redis.workflow-evaluation-stop.repository.ts";
import type { WorkflowEvaluationStopRepository } from "../workflow-evaluation-stop.repository.ts";

/** The two Redis calls the store makes, over a map, recording each write's expiry. */
function redisOverMap() {
  const values = new Map<string, string>();
  const expiries: unknown[][] = [];
  const redis: WorkflowEvaluationStopRedis = {
    exists: async (key) => (values.has(key) ? 1 : 0),
    set: async (key, value, mode, seconds) => {
      values.set(key, value);
      expiries.push([mode, seconds]);
      return "OK";
    },
  };
  return { redis, expiries };
}

const stores: [string, () => WorkflowEvaluationStopRepository][] = [
  ["memory", () => MemoryWorkflowEvaluationStopRepository.create()],
  ["redis", () => RedisWorkflowEvaluationStopRepository.create({ redis: redisOverMap().redis })],
];

describe.each(stores)("the %s evaluation stop store", (_name, create) => {
  it("answers stopped once a stop is recorded for the run", async () => {
    const stops = create();
    const run = { projectId: "project_1", runId: "run_1" };

    expect(await stops.isStopped(run)).toBe(false);
    await stops.requestStop(run);
    expect(await stops.isStopped(run)).toBe(true);
  });

  it("never answers stopped for another project's run with the same id", async () => {
    const stops = create();

    await stops.requestStop({ projectId: "project_2", runId: "run_1" });

    expect(await stops.isStopped({ projectId: "project_1", runId: "run_1" })).toBe(false);
  });
});

describe("the redis evaluation stop store", () => {
  it("writes each stop with an expiry, so a flag never outlives the hour", async () => {
    const { redis, expiries } = redisOverMap();

    await RedisWorkflowEvaluationStopRepository.create({ redis }).requestStop({
      projectId: "project_1",
      runId: "run_1",
    });

    expect(expiries).toEqual([["EX", 3600]]);
  });
});
