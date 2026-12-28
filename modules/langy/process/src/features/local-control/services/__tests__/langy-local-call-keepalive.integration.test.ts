/**
 * @vitest-environment node
 * Long-poll keeps a turn alive past the stall window during a long local call.
 * @see specs/langy/langy-local-control.feature
 */

import { DispatchError, type EventSubscriberContext } from "@langwatch/eventing";
import {
  LANGY_CONVERSATION_EVENT_TYPES,
  LANGY_CONVERSATION_EVENT_VERSIONS,
  LANGY_CONVERSATION_STATUS,
  CALL_POLL_HOLD_MS,
} from "@langwatch/langy-contract";
import { memorySessionState } from "@langwatch/process-stores";
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import type { SessionStateStore } from "@langwatch/redis-client/session-state";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { testRedisUrl } from "../../../../__tests__/support/test-redis-url.ts";
import { MemoryLangyLocalWorkspaceChannel } from "../../../../channels/memory/memory.langy-local-workspace.channel.ts";
import type { LangyConversationProcessingEvent } from "../../../../eventing/langy-conversation-state.projection.ts";
import { createAgentTurnLivenessSubscriber } from "../../../../eventing/langy-conversation.subscriber.ts";
import { LangyLocalCallMemoryRepository } from "../../../../repositories/memory/memory.langy-local-call.repository.ts";
import { LangyLocalPresenceRedisRepository } from "../../../../repositories/redis/redis.langy-local-presence.repository.ts";
import { LangyTokenBufferRedisRepository } from "../../../../repositories/redis/redis.langy-token-buffer.repository.ts";
import { LANGY_LIVENESS } from "../../../../rules/langy-streaming-constants.rules.ts";
import { LocalCallDispatcherService } from "../langy-local-call-dispatcher.service.ts";

/** How long the subscriber lets a turn go quiet before it ends it. */
const STALL_WINDOW_MS = LANGY_LIVENESS.HEARTBEAT_GRACE_MS * 3;

const projectId = "project_keepalive";
const context: EventSubscriberContext = {
  tenantId: "ignored_context_project",
  aggregateId: "ignored_context_conversation",
};

let connection: RedisConnection;
let buffer: LangyTokenBufferRedisRepository;
let store: SessionStateStore;
let now = 1_752_600_100_000;

const startedAt = (): number => now;

/** The person who shared the folder, as the user module answers for them. */
const someone = {
  id: "user_1",
  name: "Ada Lovelace",
  email: "ada@example.com",
  emailVerified: true,
  image: null,
  pendingSsoSetup: false,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  lastLoginAt: null,
  deactivatedAt: null,
};

function workspace(conversationId: string) {
  return {
    conversationId,
    projectId,
    userId: "user_1",
    requestId: "lcr_1",
    instanceId: "lci_1",
    hostname: "rogerio-mbp",
    connectedAt: now,
    lastSeenAt: now,
    workspace: { root: "/Users/dev/acme-app", name: "acme-app", os: "darwin" },
  };
}

/** The event that arms the check, and the record the check reads. */
function livenessEvent(
  conversationId: string,
  turnId: string,
  acceptedAt: number,
): LangyConversationProcessingEvent {
  return {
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
}

function subscriberOver({
  turnId,
  acceptedAt,
}: {
  conversationId: string;
  turnId: string;
  acceptedAt: number;
}) {
  const failTurn = vi.fn().mockResolvedValue(undefined);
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
    turnDispatch: { dispatchTurn: vi.fn().mockResolvedValue(undefined) },
    recordHandoff: { recordTurnHandoff: vi.fn().mockResolvedValue(undefined) },
    handoffStore: { read: async () => ({ kind: "miss" as const }) },
    turnHolder: { turnState: async () => "unknown" as const },
    clock: () => now,
  });
  return { subscriber, failTurn };
}

/**
 * The worker's side of a call that has not answered yet: one poll request per
 * hold, for as long as the test says.
 */
async function pollFor({
  dispatcher,
  callId,
  forMs,
}: {
  dispatcher: LocalCallDispatcherService;
  callId: string;
  forMs: number;
}): Promise<void> {
  const until = now + forMs;
  while (now < until) {
    await dispatcher.poll({ callId, holdMs: 0 });
    now += CALL_POLL_HOLD_MS;
  }
}

beforeAll(() => {
  connection = new RedisConnectionService().connect({
    url: testRedisUrl(),
    clusterEndpoints: process.env.REDIS_CLUSTER_ENDPOINTS,
    dbIndex: process.env.REDIS_DB_INDEX,
  })!;
  if (!connection) throw new Error("This test needs a real Redis");
  buffer = LangyTokenBufferRedisRepository.create({ redis: connection });
  store = memorySessionState({ now: () => now });
});

afterAll(async () => {
  await store?.close();
  await connection?.quit();
});

describe("given a command running on the developer's machine", () => {
  describe("when it takes longer than the turn stall window", () => {
    /** @scenario "A long command keeps its turn alive" */
    it("keeps the turn live and says on the panel whose machine it runs on", async () => {
      const conversationId = "conv_alive";
      const turnId = "turn_alive";
      const acceptedAt = startedAt();
      const presence = LangyLocalPresenceRedisRepository.create({ store, now: () => now });
      await presence.register(workspace(conversationId));
      const dispatcher = LocalCallDispatcherService.create({
        calls: LangyLocalCallMemoryRepository.create({ now: () => now }),
        workspace: MemoryLangyLocalWorkspaceChannel.create(),
        presence,
        buffer,
        users: createApiFixture<UserApi>({
          findById: async ({ id }) => (id === someone.id ? someone : null),
        }),
        now: () => now,
        offlineWaitMs: 0,
        pollIntervalMs: 1,
      });
      const call = await dispatcher.start({
        projectId,
        conversationId,
        turnId,
        call: {
          tool: "local_bash",
          params: { command: "uv run pytest -q", timeout: 900 },
        },
        timeoutMs: 900_000,
      });

      await pollFor({
        dispatcher,
        callId: call.callId,
        forMs: STALL_WINDOW_MS * 2,
      });

      const { subscriber, failTurn } = subscriberOver({
        conversationId,
        turnId,
        acceptedAt,
      });
      const outcome = await subscriber
        .handle(livenessEvent(conversationId, turnId, acceptedAt), context)
        .then(() => null)
        .catch((error: unknown) => error);

      // A live turn is re-checked, never ended.
      expect(outcome).toBeInstanceOf(DispatchError);
      expect((outcome as DispatchError).retryable).toBe(true);
      expect(failTurn).not.toHaveBeenCalled();

      const tail = await buffer.readTail({ conversationId, turnId });
      const statuses = tail.reads
        .map((read) => read.entry)
        .filter((entry) => entry.type === "status")
        .map((entry) => (entry as { status: string }).status);
      expect(statuses[0]).toBe("Running on Ada's machine");
    });
  });

  describe("when nothing is polling for its result any more", () => {
    /** @scenario "A long command keeps its turn alive" */
    it("ends the turn, so a dead worker is still caught", async () => {
      const conversationId = "conv_gone";
      const turnId = "turn_gone";
      const acceptedAt = startedAt();
      const presence = LangyLocalPresenceRedisRepository.create({ store, now: () => now });
      await presence.register(workspace(conversationId));
      const dispatcher = LocalCallDispatcherService.create({
        calls: LangyLocalCallMemoryRepository.create({ now: () => now }),
        workspace: MemoryLangyLocalWorkspaceChannel.create(),
        presence,
        now: () => now,
        offlineWaitMs: 0,
        pollIntervalMs: 1,
      });
      await dispatcher.start({
        projectId,
        conversationId,
        turnId,
        call: { tool: "local_bash", params: { command: "uv run pytest -q" } },
        timeoutMs: 900_000,
      });
      now += STALL_WINDOW_MS * 2;

      const { subscriber, failTurn } = subscriberOver({
        conversationId,
        turnId,
        acceptedAt,
      });
      await subscriber.handle(livenessEvent(conversationId, turnId, acceptedAt), context);

      expect(failTurn).toHaveBeenCalledWith(
        expect.objectContaining({ projectId, conversationId, turnId }),
      );
    });
  });
});
