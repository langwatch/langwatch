/**
 * @vitest-environment node
 * A turn handed off on shutdown is revived from its handoff after a worker gap longer than the
 * stall window, over a real Redis.
 * @see specs/langy/langy-turn-recovery.feature
 */

import type { EventSubscriberContext } from "@langwatch/eventing";
import { generate } from "@langwatch/ksuid";
import {
  LANGY_CONVERSATION_EVENT_TYPES,
  LANGY_CONVERSATION_EVENT_VERSIONS,
  LANGY_CONVERSATION_STATUS,
  langyWorkerCredentialsSchema,
} from "@langwatch/langy-contract";
import { mintRunToken, signFrame } from "@langwatch/langy-process/streaming/langy-frame-auth";
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LangyWorker } from "../channels/langy-worker.channel.ts";
import type { LangyConversationProcessingEvent } from "../eventing/langy-conversation-state.projection.ts";
import {
  createAgentTurnLivenessSubscriber,
  LANGY_HEARTBEAT_GRACE_MS,
} from "../eventing/langy-conversation.subscriber.ts";
import { LANGY_HANDOFF_TTL_SECONDS } from "../repositories/langy-live-turn.repository.ts";
import { RedisLangyEffectRepository } from "../repositories/redis/redis.langy-effect.repository.ts";
import { LangyTokenBufferRedisRepository } from "../repositories/redis/redis.langy-token-buffer.repository.ts";
import { LangyTurnHandoffRedisRepository } from "../repositories/redis/redis.langy-turn-handoff.repository.ts";
import { RedisLangyTurnRelayRepository } from "../repositories/redis/redis.langy-turn-relay.repository.ts";
import { LANGY_LIVENESS } from "../rules/langy-streaming-constants.rules.ts";
import { testRedisUrl } from "./support/test-redis-url.ts";

const STALL_WINDOW_MS = LANGY_LIVENESS.HEARTBEAT_GRACE_MS * 3;
const projectId = "project_shutdown_resume";
const context: EventSubscriberContext = {
  tenantId: "ignored_context_project",
  aggregateId: "ignored_context_conversation",
};

let connection: RedisConnection;

beforeAll(() => {
  connection = new RedisConnectionService().connect({
    url: testRedisUrl(),
    clusterEndpoints: process.env.REDIS_CLUSTER_ENDPOINTS,
    dbIndex: process.env.REDIS_DB_INDEX,
  })!;
  if (!connection) throw new Error("This test needs a real Redis");
});

afterAll(async () => {
  await connection?.quit();
});

type Dispatched = Parameters<LangyWorker["dispatch"]>[0];
type RecordedHandoff = { conversationId: string; turnId: string; token: string };

const apiKeyOf = (credentials: unknown) =>
  langyWorkerCredentialsSchema.parse(credentials).langwatchApiKey;

/** Answers like the agent: a dispatch without a key asks for credentials. */
class RecordingWorker extends LangyWorker {
  readonly dispatched: Dispatched[] = [];
  async probe() {
    return false;
  }
  async warm() {}
  async dispatch(input: Dispatched) {
    this.dispatched.push(input);
    return apiKeyOf(input.credentials) ? ("accepted" as const) : ("credentialsRequired" as const);
  }
  async cancel() {}
}

/** A turn handed off over a real relay and Redis, and a liveness check at `checkedAfterMs`. */
async function handOffThenCheck({ checkedAfterMs }: { checkedAfterMs: number }) {
  const conversationId = `conv_${generate("test").toString()}`;
  const turnId = `turn_${generate("test").toString()}`;
  const runToken = mintRunToken();
  const identity = { projectId, userId: "user_1", conversationId, turnId };
  const handoff = LangyTurnHandoffRedisRepository.create({ redis: connection });
  const buffer = LangyTokenBufferRedisRepository.create({ redis: connection });
  await handoff.stash({
    projectId,
    conversationId,
    turnId,
    actorUserId: "user_1",
    prompt: "run the eval three times",
    system: "be helpful",
    credentials: {
      llmVirtualKey: "virtual-key",
      langwatchEndpoint: "https://langwatch.example",
      gatewayBaseUrl: "https://gateway.example/v1",
      organizationId: "organization-1",
      langwatchApiKey: "key-the-exiting-worker-revokes",
      langwatchApiKeyId: "apikey_old",
      langwatchKeyRole: "person",
    },
    runToken,
  });
  const relayHandoffs: RecordedHandoff[] = [];
  const relay = RedisLangyTurnRelayRepository.create({
    conversations: {
      findRunToken: async () => null,
      recordToolCallStarted: async () => {},
      recordToolCallCompleted: async () => {},
      ingestAgentTurnResult: async () => {},
      recordTurnHandoff: async (input) => {
        relayHandoffs.push(input);
      },
      recordPlanUpdated: async () => {},
    },
    buffer,
    reserveFrameNonce: async () => true,
    handoff,
    resourceLinks: {
      remember: async () => {},
      resolve: async () => ({ kind: "miss" as const }),
    },
    baseHost: "https://app.langwatch.ai",
  });
  const send = (payload: unknown) =>
    relay.handle(signFrame(runToken, identity, JSON.stringify(payload)));

  const startedAt = Date.now();
  expect(await send({ type: "heartbeat" })).toEqual({ status: "applied" });
  expect(await send({ type: "handoff", resumeToken: "opaque-resume" })).toEqual({
    status: "terminal",
  });

  const worker = new RecordingWorker();
  const failed: string[] = [];
  const minted: string[] = [];
  const livenessHandoffs: RecordedHandoff[] = [];
  const { workerDispatch } = RedisLangyEffectRepository.create({
    handoffStore: handoff,
    worker,
    mintSessionKey: async () => {
      minted.push("apikey_new");
      return { token: "fresh-key", apiKeyId: "apikey_new" };
    },
    revokeSessionKey: async () => {},
    isSessionKeyRetired: async () => false,
    failTurn: {
      failTurn: async (input) => {
        failed.push(input.turnId);
      },
    },
    markError: async () => {},
    titleGenerator: async () => ({ outcome: "unchanged" as const }),
    saveTitle: async () => {},
  });
  const acceptedAt = startedAt - 12 * 60 * 1000;
  const subscriber = createAgentTurnLivenessSubscriber({
    buffer,
    conversations: {
      getById: async () => ({
        cursor: { acceptedAt, eventId: `evt_${turnId}` },
        status: LANGY_CONVERSATION_STATUS.RUNNING,
        currentTurnId: turnId,
        lastActivityAtMs: acceptedAt,
      }),
    },
    failTurn: {
      failTurn: async (input) => {
        failed.push(input.turnId);
      },
    },
    turnDispatch: workerDispatch,
    recordHandoff: {
      recordTurnHandoff: async (input) => {
        livenessHandoffs.push(input);
      },
    },
    handoffStore: handoff,
    turnHolder: { turnState: async () => "unknown" as const },
    clock: () => startedAt + checkedAfterMs,
  });
  const event = {
    id: `evt_${turnId}`,
    aggregateId: conversationId,
    aggregateType: "langy_conversation",
    tenantId: projectId,
    createdAt: acceptedAt,
    occurredAt: acceptedAt,
    type: LANGY_CONVERSATION_EVENT_TYPES.AGENT_TURN_ACCEPTED,
    version: LANGY_CONVERSATION_EVENT_VERSIONS.AGENT_TURN_ACCEPTED,
    data: { conversationId, turnId },
  } as LangyConversationProcessingEvent;

  await subscriber.handle(event, context).catch(() => undefined);
  return {
    conversationId,
    turnId,
    runToken,
    worker,
    failed,
    minted,
    relayHandoffs,
    livenessHandoffs,
  };
}

describe("given a running turn that the worker handed off with a resume token on shutdown", () => {
  describe("when no worker answered for longer than the stall window", () => {
    /** @scenario "A turn handed off on shutdown resumes after a worker gap longer than the stall window" */
    it("revives the same turn with the resume token and a fresh session key", async () => {
      const result = await handOffThenCheck({ checkedAfterMs: STALL_WINDOW_MS * 2 });

      expect(result.failed).toEqual([]);
      expect(result.relayHandoffs).toEqual([]);
      expect(result.livenessHandoffs).toEqual([]);
      expect(result.minted).toEqual(["apikey_new"]);
      expect(result.worker.dispatched.at(-1)).toMatchObject({
        intent: "revive",
        conversationId: result.conversationId,
        turnId: result.turnId,
        runToken: result.runToken,
        resumeToken: "opaque-resume",
      });
      expect(apiKeyOf(result.worker.dispatched.at(-1)?.credentials)).toBe("fresh-key");
      for (const call of result.worker.dispatched) {
        expect(apiKeyOf(call.credentials)).not.toBe("key-the-exiting-worker-revokes");
      }
    });
  });

  describe("when no worker took the checkpoint before its handoff was about to lapse", () => {
    /** @scenario "A checkpoint no worker took in time waits for the next message" */
    it("keeps the checkpoint on the conversation instead of failing the turn", async () => {
      const result = await handOffThenCheck({
        checkedAfterMs: LANGY_HANDOFF_TTL_SECONDS * 1000 - LANGY_HEARTBEAT_GRACE_MS,
      });

      expect(result.failed).toEqual([]);
      expect(result.worker.dispatched).toEqual([]);
      expect(result.livenessHandoffs).toEqual([
        expect.objectContaining({
          conversationId: result.conversationId,
          turnId: result.turnId,
          token: "opaque-resume",
        }),
      ]);
    });
  });
});
