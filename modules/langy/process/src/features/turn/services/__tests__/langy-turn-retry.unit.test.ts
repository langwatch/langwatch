/**
 * Try again, and the next message, after a turn ended: real admission, relay, Stop and outbox
 * dispatch over the one handoff store they share, so a turn's ending can only ever hold back
 * that turn. See specs/langy/langy-turn-recovery.feature.
 */
import { mintRunToken, signFrame } from "@langwatch/langy-process/streaming/langy-frame-auth";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { memoryRedisDouble } from "@langwatch/test-harness/client-doubles/redis";
import { describe, expect, it, vi } from "vitest";

import {
  conversationDetail,
  langyTurnDeps,
  workerCredentials,
} from "../../../../__tests__/support/langy-turn-deps.ts";
import type { LangyWorker } from "../../../../channels/langy-worker.channel.ts";
import { MemoryLangyRepositories } from "../../../../repositories/memory/memory.langy.repositories.ts";
import { RedisLangyEffectRepository } from "../../../../repositories/redis/redis.langy-effect.repository.ts";
import { LangyTurnHandoffRedisRepository } from "../../../../repositories/redis/redis.langy-turn-handoff.repository.ts";
import {
  type LangyRelayConversations,
  RedisLangyTurnRelayRepository,
} from "../../../../repositories/redis/redis.langy-turn-relay.repository.ts";
import { LangyTurnService } from "../langy-turn.service.ts";

const IDS = { projectId: "project-1", conversationId: "conversation-1", userId: "user-1" };
const RUN_TOKEN = mintRunToken();
const ENDINGS = ["finished", "failed", "stopped"] as const;

type TurnRef = { projectId: string; conversationId: string; turnId: string };

/** The turn service over real live-edge stores; `release` stands in for the terminal event. */
function turnService({
  repositories,
  handoffStore,
  release,
}: {
  repositories: ReturnType<typeof MemoryLangyRepositories.create>;
  handoffStore: LangyTurnHandoffRedisRepository;
  release: (turn: TurnRef) => Promise<void>;
}) {
  return LangyTurnService.create({
    ...langyTurnDeps({
      conversations: {
        ensureConversation: async () => ({ id: IDS.conversationId, isNew: false }),
        findByIdVisible: async () => conversationDetail({ id: IDS.conversationId }),
        findPendingHandoff: async () => null,
        findRunToken: async () => RUN_TOKEN,
        acceptTurn: async () => ({ turnId: "accepted" }),
        finalizeTurn: async ({ projectId, conversationId, turnId }) => {
          await release({ projectId, conversationId, turnId });
          return { messageId: "message-1" };
        },
      },
      credentials: {
        getOrProvision: async () => workerCredentials(),
        findEgressAllowlist: async () => null,
        resolveMirrorTier: async () => "content" as const,
        findModelsAllowed: async () => null,
      },
      models: { resolve: async () => ({ modelId: "openai/gpt-5-mini" }) },
      worker: {
        probe: async () => false,
        dispatch: async () => "accepted" as const,
        cancel: async () => undefined,
      },
      sessionKeys: { mint: async () => ({ token: "session-key", apiKeyId: "key-1" }) },
      context: { render: () => null },
      uiActionSurface: { resolve: async () => true },
      metrics: { count: () => undefined },
      messages: { findAllByConversation: async () => [] },
    }),
    admission: repositories.admission,
    accessStore: repositories.turnAccess,
    tokenBuffer: repositories.tokenBuffer.open(),
    handoffStore,
  });
}

/** One conversation: what the browser sends, how its turns end, and what the outbox delivers. */
function openConversation() {
  const repositories = MemoryLangyRepositories.create();
  const handoffStore = LangyTurnHandoffRedisRepository.create({ redis: memoryRedisDouble() });
  const release = (turn: TurnRef) => repositories.admission.release(turn);
  const turns = turnService({ repositories, handoffStore, release });
  const outboxDispatch = vi.fn<LangyWorker["dispatch"]>(async () => "accepted");
  const { workerDispatch } = RedisLangyEffectRepository.create({
    handoffStore,
    worker: createApiFixture<LangyWorker>({ dispatch: outboxDispatch }, "worker"),
    mintSessionKey: vi.fn(),
    revokeSessionKey: vi.fn(),
    isSessionKeyRetired: async () => false,
    titleGenerator: vi.fn(),
    saveTitle: vi.fn(),
    failTurn: { failTurn: vi.fn() },
    markError: vi.fn(),
  });

  /**
   * The keys `turnIdempotencyKey` in the browser's langy-chat-transport.ts sends. The words never
   * change, so only the key can tell one try, or one message, from another.
   */
  const send = async ({ messageId, retry = 0 }: { messageId: string; retry?: number }) => {
    const { turnId } = await turns.startConversationTurn({
      projectId: IDS.projectId,
      idempotencyKey:
        retry === 0 ? `${messageId}:submit-message` : `${messageId}:regenerate-message:${retry}`,
      session: { user: { id: IDS.userId } },
      requestedConversationId: IDS.conversationId,
      messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
      isRetry: retry > 0,
      turnContext: {},
    });
    return turnId;
  };

  const relayFrame = async ({ turnId, payload }: { turnId: string; payload: object }) => {
    const relay = RedisLangyTurnRelayRepository.create({
      conversations: createApiFixture<LangyRelayConversations>(
        { ingestAgentTurnResult: release },
        "conversations",
      ),
      buffer: repositories.tokenBuffer.open(),
      frameDedup: repositories.frameDedup,
      handoff: handoffStore,
      resourceLinks: repositories.resourceLinks,
      baseHost: "https://app.langwatch.ai",
    });
    await relay.handle(signFrame(RUN_TOKEN, { ...IDS, turnId }, JSON.stringify(payload)));
  };

  const endTurn = {
    finished: (turnId: string) =>
      relayFrame({ turnId, payload: { type: "final", text: "the answer" } }),
    failed: (turnId: string) =>
      relayFrame({ turnId, payload: { type: "error", error: "agent error" } }),
    stopped: (turnId: string) => turns.stopTurn({ ...IDS, turnId }),
  };

  const deliverFromOutbox = (turnId: string) =>
    workerDispatch.dispatchTurn({
      projectId: IDS.projectId,
      conversationId: IDS.conversationId,
      turnId,
      resumeFromTurnId: null,
    });
  const dispatchedTurnIds = () => outboxDispatch.mock.calls.map(([input]) => input.turnId);

  return { send, endTurn, deliverFromOutbox, dispatchedTurnIds };
}

describe("given a message whose turn ended", () => {
  describe("when the person tries again, twice", () => {
    /** @scenario "Trying again runs a new turn however the one before it ended" */
    it.each(ENDINGS)("runs every try as its own turn after a %s one", async (ending) => {
      const { send, endTurn, deliverFromOutbox, dispatchedTurnIds } = openConversation();

      const first = await send({ messageId: "message-1" });
      await endTurn[ending](first);
      const second = await send({ messageId: "message-1", retry: 1 });
      await deliverFromOutbox(first);
      await deliverFromOutbox(second);
      await endTurn[ending](second);
      const third = await send({ messageId: "message-1", retry: 2 });
      await deliverFromOutbox(second);
      await deliverFromOutbox(third);

      expect(new Set([first, second, third]).size).toBe(3);
      expect(dispatchedTurnIds()).toEqual([second, third]);
    });
  });
});

describe("given a running turn a person stopped", () => {
  describe("when the turn is delivered again", () => {
    /** @scenario "A running turn a person stopped stays stopped when it is delivered again" */
    it("does not send the turn to a worker again", async () => {
      const { send, endTurn, deliverFromOutbox, dispatchedTurnIds } = openConversation();
      const turnId = await send({ messageId: "message-1" });
      await deliverFromOutbox(turnId);

      await endTurn.stopped(turnId);
      await deliverFromOutbox(turnId);

      expect(dispatchedTurnIds()).toEqual([turnId]);
    });
  });

  describe("when the person sends the next message", () => {
    /** @scenario "The next message still runs after a person stopped the turn before it" */
    it("sends the new turn to a worker", async () => {
      const { send, endTurn, deliverFromOutbox, dispatchedTurnIds } = openConversation();
      const stopped = await send({ messageId: "message-1" });
      await endTurn.stopped(stopped);

      const next = await send({ messageId: "message-2" });
      await deliverFromOutbox(next);

      expect(next).not.toBe(stopped);
      expect(dispatchedTurnIds()).toEqual([next]);
    });
  });
});
