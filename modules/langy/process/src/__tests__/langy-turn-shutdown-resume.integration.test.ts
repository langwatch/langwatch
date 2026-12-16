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
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { LangyWorker } from "../channels/langy-worker.channel.ts";
import type { LangyConversationProcessingEvent } from "../eventing/langy-conversation-state.projection.ts";
import { createAgentTurnLivenessSubscriber } from "../eventing/langy-conversation.subscriber.ts";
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

describe("given a running turn that the worker handed off with a resume token on shutdown", () => {
  describe("when no worker answered for longer than the stall window", () => {
    /** @scenario "A turn handed off on shutdown resumes after a worker gap longer than the stall window" */
    it("revives the same turn with the resume token and a fresh session key", async () => {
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
      const conversations = {
        findRunToken: vi.fn(async () => null),
        recordToolCallStarted: vi.fn(async () => {}),
        recordToolCallCompleted: vi.fn(async () => {}),
        ingestAgentTurnResult: vi.fn(async () => {}),
        recordTurnHandoff: vi.fn(async () => {}),
        recordPlanUpdated: vi.fn(async () => {}),
      };
      const relay = RedisLangyTurnRelayRepository.create({
        conversations,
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

      const apiKeyOf = (credentials: unknown) =>
        langyWorkerCredentialsSchema.parse(credentials).langwatchApiKey;
      const dispatch = vi.fn<LangyWorker["dispatch"]>(async ({ credentials }) =>
        apiKeyOf(credentials) ? "accepted" : "credentialsRequired",
      );
      const failTurn = vi.fn().mockResolvedValue(undefined);
      const mintSessionKey = vi.fn(async () => ({ token: "fresh-key", apiKeyId: "apikey_new" }));
      const { workerDispatch } = RedisLangyEffectRepository.create({
        handoffStore: handoff,
        worker: new (class extends LangyWorker {
          async probe() {
            return false;
          }
          async warm() {}
          dispatch(input: Parameters<LangyWorker["dispatch"]>[0]) {
            return dispatch(input);
          }
          async cancel() {}
        })(),
        mintSessionKey,
        revokeSessionKey: vi.fn(async () => {}),
        failTurn: { failTurn },
        markError: vi.fn(async () => {}),
        titleGenerator: vi.fn(),
        saveTitle: vi.fn(async () => {}),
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
        failTurn: { failTurn },
        turnDispatch: workerDispatch,
        handoffStore: handoff,
        clock: () => startedAt + STALL_WINDOW_MS * 2,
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

      expect(failTurn).not.toHaveBeenCalled();
      expect(conversations.recordTurnHandoff).not.toHaveBeenCalled();
      expect(mintSessionKey).toHaveBeenCalledOnce();
      expect(dispatch).toHaveBeenLastCalledWith(
        expect.objectContaining({
          intent: "revive",
          conversationId,
          turnId,
          runToken,
          resumeToken: "opaque-resume",
          credentials: expect.objectContaining({
            langwatchApiKey: "fresh-key",
            langwatchApiKeyId: "apikey_new",
          }),
        }),
      );
      for (const [call] of dispatch.mock.calls) {
        expect(apiKeyOf(call.credentials)).not.toBe("key-the-exiting-worker-revokes");
      }
    });
  });
});
