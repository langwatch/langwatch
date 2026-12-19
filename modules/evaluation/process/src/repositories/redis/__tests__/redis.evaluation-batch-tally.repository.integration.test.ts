/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-batch-level.feature
 */
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RedisEvaluationBatchTallyRepository } from "../redis.evaluation-batch-tally.repository.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const PROJECT = `project-batch-tally-${Date.now()}`;
const MONITOR = "monitor-batch-tally";
const END = Date.parse("2026-12-18T00:00:00.000Z");
const KEY = { projectId: PROJECT, monitorId: MONITOR, periodEndMs: END };
const TTL_MS = 60_000;

describe.skipIf(!redisUrl)("the batch tally over Redis", () => {
  let redis: RedisConnection;
  let tallies: RedisEvaluationBatchTallyRepository;

  beforeAll(() => {
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
    tallies = RedisEvaluationBatchTallyRepository.create({ redis });
  });

  afterAll(async () => {
    const keys = await redis?.keys(`evaluation:batch_tally:{${PROJECT}:*`);
    if (keys?.length) await redis.del(...keys);
    await redis?.quit();
  });

  /** @scenario "A batch item counted again counts once, as its latest outcome" */
  it("counts an item once, as its latest outcome, and reads a window with none as null", async () => {
    await tallies.increment({ ...KEY, evaluationId: "eval-1", outcome: "failed", ttlMs: TTL_MS });
    await tallies.increment({ ...KEY, evaluationId: "eval-1", outcome: "judged", ttlMs: TTL_MS });
    await tallies.increment({ ...KEY, evaluationId: "eval-1", outcome: "judged", ttlMs: TTL_MS });
    await tallies.increment({ ...KEY, evaluationId: "eval-2", outcome: "capped", ttlMs: TTL_MS });
    await tallies.increment({ ...KEY, evaluationId: "eval-3", outcome: "skipped", ttlMs: TTL_MS });

    await expect(
      tallies.findTallies({
        projectId: PROJECT,
        monitorId: MONITOR,
        periodEndsMs: [END, END - 86_400_000],
      }),
    ).resolves.toEqual([{ judged: 1, capped: 1, skipped: 1, failed: 0 }, null]);
  });
});
