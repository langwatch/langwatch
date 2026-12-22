import { randomUUID } from "node:crypto";

/**
 * @vitest-environment node
 * A thread-level evaluation queued through the real dispatcher options into a real group queue on
 * Redis, grouped as the command groups it: one run the idle window after the thread's last trace.
 * Spec: modules/evaluation/specs/evaluation-service.feature
 */
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type {
  EventingCommands,
  EventingCommandSender,
  QueueSendOptions,
} from "@langwatch/eventing";
import { GroupQueueProcessor } from "@langwatch/group-queue";
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { ExecuteEvaluationCommand } from "../../eventing/evaluation-execution.intent.ts";
import type { EvaluationProcessingPipeline } from "../../eventing/evaluation-processing-definition.pipeline.ts";
import { EvaluationCommandDispatcherService } from "../evaluation-command-dispatcher.service.ts";

const IDLE_SECONDS = 1;
const IDLE_MS = IDLE_SECONDS * 1000;

type Ran = { traceId: string; atMs: number };
type QueuedCommand = ExecuteEvaluationCommandData & { jobKey: string };

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
let redis: RedisConnection;
const queues: GroupQueueProcessor<QueuedCommand>[] = [];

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
  const keys = await redis.keys("{test/thread-debounce/*");
  if (keys.length > 0) await redis.del(...keys);
});

afterAll(async () => {
  await redis?.quit();
});

/** The dispatcher bound to a consuming group queue that groups as the command does. */
async function threadQueue() {
  const ran: Ran[] = [];
  const queue = new GroupQueueProcessor<QueuedCommand>(
    {
      name: `{test/thread-debounce/${randomUUID().slice(0, 8)}}`,
      groupKey: (payload) =>
        `${payload.tenantId}/${ExecuteEvaluationCommand.getAggregateId(payload)}`,
      identify: (payload) => payload.jobKey,
      process: async (payload) => {
        ran.push({ traceId: payload.traceId, atMs: Date.now() });
      },
    },
    redis,
    { consumerEnabled: true },
  );
  queues.push(queue);
  await queue.waitUntilReady();

  const send = async (
    payload: ExecuteEvaluationCommandData,
    options?: QueueSendOptions<ExecuteEvaluationCommandData>,
  ) => {
    const dedup = options?.deduplication;
    await queue.send(
      { ...payload, jobKey: randomUUID() },
      {
        ...(options?.delay === undefined ? {} : { delay: options.delay }),
        ...(dedup ? { deduplication: { ...dedup, makeId: (queued) => dedup.makeId(queued) } } : {}),
      },
    );
  };
  const commands = EvaluationCommandDispatcherService.create();
  commands.connect(
    createApiFixture<EventingCommands<EvaluationProcessingPipeline>>({
      executeEvaluation: createApiFixture<EventingCommandSender<ExecuteEvaluationCommandData>>({
        send,
      }),
    }),
  );
  return { commands, ran };
}

const threadTrace = (traceId: string): ExecuteEvaluationCommandData => ({
  tenantId: "project-1",
  traceId,
  evaluationId: `evaluation-${randomUUID()}`,
  evaluatorId: "monitor-1",
  evaluatorType: "langevals/llm_boolean",
  occurredAt: Date.now(),
  threadId: "thread-1",
  threadIdleTimeout: IDLE_SECONDS,
});

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until(check: () => boolean, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (!check() && Date.now() < deadline) await pause(50);
}

describe.skipIf(!redisUrl)("a thread-level evaluation queued through a real group queue", () => {
  describe("when a second trace of the thread arrives before the idle window ends", () => {
    /** @scenario "A thread-level evaluation runs once, the idle window after the thread's last trace" */
    it("runs once, on the second trace, the idle window after it", async () => {
      const { commands, ran } = await threadQueue();

      await commands.queueTraceEvaluation(threadTrace("trace-1"));
      await pause(500);
      const secondSentAt = Date.now();
      await commands.queueTraceEvaluation(threadTrace("trace-2"));
      await until(() => ran.length > 0, 5_000);
      await pause(1_500);

      expect(ran.map((run) => run.traceId)).toEqual(["trace-2"]);
      expect(ran[0]!.atMs).toBeGreaterThanOrEqual(secondSentAt + IDLE_MS - 100);
    });
  });

  describe("when the thread resumes after it was judged", () => {
    /** @scenario "A thread that resumes after it was judged is judged again on its new last trace" */
    it("runs again on the new trace, the idle window after it", async () => {
      const { commands, ran } = await threadQueue();

      await commands.queueTraceEvaluation(threadTrace("trace-1"));
      await until(() => ran.length === 1, 5_000);
      await pause(300);
      const resumedAt = Date.now();
      await commands.queueTraceEvaluation(threadTrace("trace-2"));
      await until(() => ran.length === 2, 5_000);

      expect(ran.map((run) => run.traceId)).toEqual(["trace-1", "trace-2"]);
      expect(ran[1]!.atMs).toBeGreaterThanOrEqual(resumedAt + IDLE_MS - 100);
    });
  });
});
