/**
 * @vitest-environment node
 * Backfilled and new traces queued through the real dispatcher options into one real group queue
 * on Redis, grouped as the command groups them. ADR-277.
 * Spec: modules/evaluation/specs/online-evaluation-backfill.feature
 */
import { randomUUID } from "node:crypto";

import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { EventingCommands, EventingCommandSender } from "@langwatch/eventing";
import { GroupQueueProcessor } from "@langwatch/group-queue";
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { ExecuteEvaluationCommand } from "../../eventing/evaluation-execution.intent.ts";
import type { EvaluationProcessingPipeline } from "../../eventing/evaluation-processing-definition.pipeline.ts";
import { BACKFILL_LANES, backfillEvaluationId } from "../../rules/evaluation-backfill.rules.ts";
import { EvaluationCommandDispatcherService } from "../evaluation-command-dispatcher.service.ts";

const JUDGE_MS = 150;
const BACKFILLED = 200;
const LIVE = 10;

type QueuedCommand = ExecuteEvaluationCommandData & { jobKey: string };

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
let redis: RedisConnection;
const queues: GroupQueueProcessor<QueuedCommand>[] = [];
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

beforeAll(() => {
  if (!redisUrl) return;
  redis = new RedisConnectionService().connect({
    url: redisUrl,
    clusterEndpoints: undefined,
    dbIndex: undefined,
  })!;
});

afterEach(async () => {
  if (!redis) return;
  await Promise.all(queues.splice(0).map((queue) => queue.close().catch(() => undefined)));
  const keys = await redis.keys("{test/backfill-queue/*");
  if (keys.length > 0) await redis.del(...keys);
});

afterAll(async () => {
  await redis?.quit();
});

/** The dispatcher bound to a consuming queue whose judge takes `JUDGE_MS`. */
async function judgingQueue() {
  const startedAt = new Map<string, number>();
  const judging = { backfilled: 0, mostBackfilled: 0, doneBackfilled: 0 };
  const queue = new GroupQueueProcessor<QueuedCommand>(
    {
      name: `{test/backfill-queue/${randomUUID().slice(0, 8)}}`,
      groupKey: (payload) =>
        `${payload.tenantId}/${ExecuteEvaluationCommand.getAggregateId(payload)}`,
      identify: (payload) => payload.jobKey,
      process: async (payload) => {
        startedAt.set(payload.traceId, Date.now());
        if (payload.backfill) judging.backfilled += 1;
        judging.mostBackfilled = Math.max(judging.mostBackfilled, judging.backfilled);
        await pause(JUDGE_MS);
        if (!payload.backfill) return;
        judging.backfilled -= 1;
        judging.doneBackfilled += 1;
      },
    },
    redis,
    { consumerEnabled: true },
  );
  queues.push(queue);
  await queue.waitUntilReady();
  const commands = EvaluationCommandDispatcherService.create();
  commands.connect(
    createApiFixture<EventingCommands<EvaluationProcessingPipeline>>({
      executeEvaluation: createApiFixture<EventingCommandSender<ExecuteEvaluationCommandData>>({
        send: async (payload, options) => {
          const dedup = options?.deduplication;
          await queue.send(
            { ...payload, jobKey: randomUUID() },
            {
              // Only a retry's delay is kept: the others wait for an ingestion no test makes.
              delay: (payload.attempt ?? 1) > 1 ? (options?.delay ?? 0) : 0,
              ...(dedup
                ? { deduplication: { ...dedup, makeId: (queued) => dedup.makeId(queued) } }
                : {}),
            },
          );
        },
      }),
    }),
  );
  return { commands, startedAt, judging };
}

function traceOf(traceId: string, backfillId?: string): ExecuteEvaluationCommandData {
  return {
    tenantId: "project-1",
    traceId,
    evaluationId: backfillId
      ? backfillEvaluationId({ backfillId, traceId })
      : `evaluation-${randomUUID()}`,
    evaluatorId: "monitor-1",
    evaluatorType: "langevals/llm_boolean",
    occurredAt: Date.now(),
    ...(backfillId ? { backfill: { id: backfillId, monitorRevision: 1 } } : {}),
  };
}

describe.skipIf(!redisUrl)("backfilled and new traces in one queue", () => {
  /** @scenario "New traces are judged as fast while a backfill runs" */
  it("starts each new trace at once while hundreds of backfilled ones wait", async () => {
    const { commands, startedAt, judging } = await judgingQueue();
    const backfilled = Array.from({ length: BACKFILLED }, (_, index) => `old-${index}`);
    await Promise.all(
      backfilled.map((traceId) => commands.sendBackfillItem(traceOf(traceId, "backfill-1"))),
    );

    const waits: number[] = [];
    for (let index = 0; index < LIVE; index += 1) {
      const traceId = `new-${index}`;
      const sentAt = Date.now();
      await commands.queueTraceEvaluation(traceOf(traceId));
      while (!startedAt.has(traceId) && Date.now() - sentAt < 10_000) await pause(10);
      waits.push((startedAt.get(traceId) ?? Number.POSITIVE_INFINITY) - sentAt);
    }

    // The backfill still had traces waiting, and never took more than its own few groups.
    expect(judging.doneBackfilled).toBeLessThan(BACKFILLED);
    expect(judging.mostBackfilled).toBeGreaterThan(0);
    expect(judging.mostBackfilled).toBeLessThanOrEqual(BACKFILL_LANES);
    // In line behind the backfill, the last one would wait over 7 seconds.
    expect(Math.max(...waits)).toBeLessThan(2_000);
  }, 60_000);

  it("goes on with a group while one of its traces waits to be tried again", async () => {
    const { commands, startedAt } = await judgingQueue();
    const RETRY_MS = 2_000;
    const sentAt = Date.now();
    await commands.retryEvaluation({
      data: { ...traceOf("retried", "backfill-3"), attempt: 2 },
      delayMs: RETRY_MS,
    });
    // Enough traces that each of the four groups, so the retry's too, holds some.
    const others = Array.from({ length: 16 }, (_, index) => `old-${index}`);
    await Promise.all(
      others.map((traceId) => commands.sendBackfillItem(traceOf(traceId, "backfill-3"))),
    );

    while (startedAt.size < 17 && Date.now() - sentAt < 20_000) await pause(25);

    expect(startedAt.size).toBe(17);
    expect((startedAt.get("retried") ?? 0) - sentAt).toBeGreaterThanOrEqual(RETRY_MS);
    const last = Math.max(...others.map((traceId) => startedAt.get(traceId) ?? Infinity));
    expect(last).toBeLessThan(startedAt.get("retried") ?? 0);
  }, 30_000);

  it("absorbs a page that is sent again", async () => {
    const { commands, startedAt, judging } = await judgingQueue();
    for (let resend = 0; resend < 2; resend += 1) {
      for (const traceId of ["old-1", "old-2", "old-3"]) {
        await commands.sendBackfillItem(traceOf(traceId, "backfill-2"));
      }
    }

    const deadline = Date.now() + 10_000;
    while (judging.doneBackfilled < 3 && Date.now() < deadline) await pause(50);
    await pause(4 * JUDGE_MS);

    expect(startedAt.size).toBe(3);
    expect(judging.doneBackfilled).toBe(3);
  }, 30_000);
});
