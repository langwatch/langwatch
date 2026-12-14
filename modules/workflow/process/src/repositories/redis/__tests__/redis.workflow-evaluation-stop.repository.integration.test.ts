/**
 * @vitest-environment node
 * A Studio evaluation's stop over a real Redis: seen for its own project's run only, and gone
 * within the hour.
 * @see specs/nlp-go/studio-evaluation-run.feature
 */
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { evaluationStopKey } from "../../../rules/workflow-evaluation-stop.rules.ts";
import { RedisWorkflowEvaluationStopRepository } from "../redis.workflow-evaluation-stop.repository.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;

describe.skipIf(!redisUrl)("evaluation stops over Redis", () => {
  let redis: RedisConnection;
  const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const ownRun = { projectId: "project_1", runId };
  const otherProjectsRun = { projectId: "project_2", runId };

  beforeAll(() => {
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
  });

  afterAll(async () => {
    await redis?.del(evaluationStopKey(ownRun), evaluationStopKey(otherProjectsRun));
    await redis?.quit();
  });

  it("answers stopped for the run once its stop is recorded, for an hour", async () => {
    const stops = RedisWorkflowEvaluationStopRepository.create({ redis });

    expect(await stops.isStopped(ownRun)).toBe(false);
    await stops.requestStop(ownRun);

    expect(await stops.isStopped(ownRun)).toBe(true);
    const ttl = await redis.ttl(evaluationStopKey(ownRun));
    expect(ttl).toBeGreaterThan(3590);
    expect(ttl).toBeLessThanOrEqual(3600);
  });

  it("never answers stopped for another project's run with the same id", async () => {
    const stops = RedisWorkflowEvaluationStopRepository.create({ redis });

    await stops.requestStop(ownRun);

    expect(await stops.isStopped(otherProjectsRun)).toBe(false);
  });
});
