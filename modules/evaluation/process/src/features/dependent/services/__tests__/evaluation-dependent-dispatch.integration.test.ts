/**
 * @vitest-environment node
 * A reported result queues the dependent evaluation's trace on the Redis micro-batch queue.
 * ADR-249.
 * @see modules/evaluation/specs/online-evaluation-dependent.feature
 */
import { generate } from "@langwatch/ksuid";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  LABELLED_REFUND,
  planOf,
  queryMonitor,
  SUMMARY,
} from "../../../../__tests__/support/evaluation-query-match.fixtures.ts";
import { RedisEvaluationMicrobatchQueueRepository } from "../../../../repositories/redis/redis.evaluation-microbatch-queue.repository.ts";
import { EvaluationMicrobatchQueueService } from "../../../microbatch/services/evaluation-microbatch-queue.service.ts";
import { EvaluationDependentDispatchService } from "../evaluation-dependent-dispatch.service.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const DEPENDENT = "monitor-test";
const TRACE = "trace-evaluation-test";

describe.skipIf(!redisUrl)("a reported result on the Redis micro-batch queue", () => {
  let redis: RedisConnection;
  let queue: RedisEvaluationMicrobatchQueueRepository;

  beforeAll(() => {
    redis = new RedisConnectionService().connect({
      url: redisUrl!,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
    queue = RedisEvaluationMicrobatchQueueRepository.create({ redis });
  });

  afterAll(async () => {
    const keys = await redis?.keys("evaluation:microbatch:{project_dependent_*");
    if (keys?.length) await redis.del(...keys);
    await redis?.quit();
  });

  /** @scenario "A reported result runs the dependent evaluation through the micro-batch" */
  it("queues the dependent's trace with the upstream result, once per result", async () => {
    const project = `project_dependent_${generate("test").toString().toLowerCase()}`;
    const dispatch = EvaluationDependentDispatchService.create({
      monitors: createApiFixture<MonitorApi>({
        findDependents: async () => [
          { monitor: queryMonitor({ plan: planOf([LABELLED_REFUND]) }), chainPlace: 2 },
        ],
      }),
      traces: createApiFixture<TraceApi>({
        findSummary: async () => ({ ...SUMMARY, occurredAt: 1_000 }),
      }),
      flag: { isOnStrictly: async () => true },
      queue: EvaluationMicrobatchQueueService.create({ queue }),
    });
    const report = (label: string) =>
      dispatch.dispatch({
        tenantId: project,
        occurredAt: 2_000,
        result: {
          evaluationId: "evaluation-upstream",
          evaluatorId: "monitor-a",
          traceId: TRACE,
          status: "processed",
          label,
          passed: null,
          score: null,
          details: null,
        },
      });

    await report("unresolved");
    await report("redelivered");

    const queued = await queue.takeDue({
      projectId: project,
      monitorId: DEPENDENT,
      now: Number.MAX_SAFE_INTEGER,
      limit: 10,
    });
    expect(queued).toEqual([
      {
        slot: expect.stringMatching(new RegExp(`^${TRACE}/eval_dep_`)),
        entry: {
          ticks: 0,
          data: expect.objectContaining({
            tenantId: project,
            evaluatorId: DEPENDENT,
            dependency: expect.objectContaining({ label: "unresolved" }),
          }),
        },
      },
    ]);
  });
});
