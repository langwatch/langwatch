/**
 * @vitest-environment node
 * A turn that finished while the control plane restarted: the liveness timer asks the worker
 * manager over HTTP before it calls the silent turn stopped, over a real Redis.
 * @see specs/langy/langy-turn-recovery.feature
 */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { DispatchError, type EventSubscriberContext } from "@langwatch/eventing";
import { generate } from "@langwatch/ksuid";
import {
  LANGY_CONVERSATION_EVENT_TYPES,
  LANGY_CONVERSATION_EVENT_VERSIONS,
  LANGY_CONVERSATION_STATUS,
} from "@langwatch/langy-contract";
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { HttpLangyWorkerChannel } from "../channels/http/http.langy-worker.channel.ts";
import type { LangyConversationProcessingEvent } from "../eventing/langy-conversation-state.projection.ts";
import {
  createAgentTurnLivenessSubscriber,
  LANGY_HEARTBEAT_GRACE_MS,
} from "../eventing/langy-conversation.subscriber.ts";
import { LangyTokenBufferRedisRepository } from "../repositories/redis/redis.langy-token-buffer.repository.ts";
import { LangyTurnHandoffRedisRepository } from "../repositories/redis/redis.langy-turn-handoff.repository.ts";
import { LangyWorkerMetricsNullService } from "../services/langy-worker-metrics-null.service.ts";
import { testRedisUrl } from "./support/test-redis-url.ts";

const projectId = "project_final_delivery";
const internalSecret = "test-internal-secret";
const context: EventSubscriberContext = {
  tenantId: "ignored_context_project",
  aggregateId: "ignored_context_conversation",
};

let connection: RedisConnection;
let manager: Server;
let managerUrl: string;
/** What the fake worker manager answers for each turn id. */
const turnStates = new Map<string, string>();
const asked: {
  projectId: string;
  conversationId: string;
  turnId: string;
  authorization?: string;
}[] = [];

beforeAll(async () => {
  connection = new RedisConnectionService().connect({
    url: testRedisUrl(),
    clusterEndpoints: process.env.REDIS_CLUSTER_ENDPOINTS,
    dbIndex: process.env.REDIS_DB_INDEX,
  })!;
  if (!connection) throw new Error("This test needs a real Redis");
  manager = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      if (req.method !== "POST" || req.url !== "/worker/turn-state") {
        res.writeHead(404).end();
        return;
      }
      const parsed = JSON.parse(body) as {
        projectId: string;
        conversationId: string;
        turnId: string;
      };
      asked.push({ ...parsed, authorization: req.headers.authorization });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ state: turnStates.get(parsed.turnId) ?? "unknown" }));
    });
  });
  await new Promise<void>((resolve) => manager.listen(0, "127.0.0.1", resolve));
  managerUrl = `http://127.0.0.1:${(manager.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await connection?.quit();
  await new Promise<void>((resolve) => manager?.close(() => resolve()));
});

/** A finished turn whose final is in the worker's hands, silent past the stall window. */
async function checkSilentFinishedTurn({ managerSays }: { managerSays: string }) {
  const conversationId = `conv_${generate("test").toString()}`;
  const turnId = `turn_${generate("test").toString()}`;
  turnStates.set(turnId, managerSays);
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
    },
    runToken: "run-token",
  });
  const startedAt = Date.now();
  await buffer.heartbeat({ conversationId, turnId });

  const failed: { turnId: string; error: string }[] = [];
  const dispatched: string[] = [];
  const acceptedAt = startedAt - 39 * 60 * 1000;
  const subscriber = createAgentTurnLivenessSubscriber({
    buffer,
    conversations: {
      getById: async () => ({
        cursor: { acceptedAt, eventId: `evt_${turnId}` },
        status: LANGY_CONVERSATION_STATUS.RUNNING,
        currentTurnId: turnId,
        lastActivityAtMs: startedAt - 5 * 60 * 1000,
      }),
    },
    failTurn: {
      failTurn: async (input) => {
        failed.push({ turnId: input.turnId, error: input.error });
      },
    },
    turnDispatch: {
      dispatchTurn: async (input) => {
        dispatched.push(input.turnId);
      },
    },
    recordHandoff: { recordTurnHandoff: async () => {} },
    handoffStore: handoff,
    turnHolder: HttpLangyWorkerChannel.create({
      agentUrl: managerUrl,
      internalSecret,
      metrics: LangyWorkerMetricsNullService.create(),
    }),
    clock: () => startedAt + LANGY_HEARTBEAT_GRACE_MS * 4,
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

  const outcome = await subscriber.handle(event, context).then(
    () => "handled" as const,
    (error: unknown) => {
      const rearmed =
        error instanceof DispatchError &&
        error.retryable &&
        error.retryAfterMs === LANGY_HEARTBEAT_GRACE_MS;
      if (!rearmed) throw error;
      return "re-armed" as const;
    },
  );
  return { conversationId, turnId, outcome, failed, dispatched };
}

describe("given a turn that finished while the control plane was restarting", () => {
  describe("when its worker still holds the turn while it delivers the answer", () => {
    /** @scenario "A silent turn its worker still holds is not failed" */
    it("re-arms the liveness check instead of failing the turn", async () => {
      const result = await checkSilentFinishedTurn({ managerSays: "held" });

      expect(result.outcome).toBe("re-armed");
      expect(result.failed).toEqual([]);
      expect(result.dispatched).toEqual([]);
      expect(asked.at(-1)).toEqual({
        projectId,
        conversationId: result.conversationId,
        turnId: result.turnId,
        authorization: `Bearer ${internalSecret}`,
      });
    });
  });

  describe("when its worker gave up delivering the answer", () => {
    /** @scenario "An answer the worker could not deliver fails as undelivered" */
    it("fails the turn saying the answer could not be delivered", async () => {
      const result = await checkSilentFinishedTurn({ managerSays: "undelivered" });

      expect(result.outcome).toBe("handled");
      expect(result.failed).toHaveLength(1);
      const code = (JSON.parse(result.failed[0]!.error) as { code: string }).code;
      expect(code).toBe("langy_turn_result_undelivered");
      expect(code).not.toBe("langy_worker_stopped");
    });
  });
});
