import type { EventSubscriberContext } from "@langwatch/eventing";
import { createTenantId, DispatchError } from "@langwatch/eventing";
import { NotFoundError } from "@langwatch/handled-error";
import {
  LANGY_CONVERSATION_EVENT_TYPES,
  LANGY_CONVERSATION_EVENT_VERSIONS,
  LANGY_CONVERSATION_STATUS,
} from "@langwatch/langy-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import type { LangyConversationProcessingEvent } from "../eventing/langy-conversation-state.projection.ts";
import {
  createAgentTurnLivenessSubscriber,
  LANGY_HEARTBEAT_GRACE_MS,
  type LangyConversationLivenessRecord,
} from "../eventing/langy-conversation.subscriber.ts";
import {
  LANGY_HANDOFF_TTL_SECONDS,
  type LangyTurnHandoff,
} from "../repositories/langy-live-turn.repository.ts";
import { LANGY_LIVENESS } from "../rules/langy-streaming-constants.rules.ts";

const NOW = 1_752_600_100_000;
const ACCEPTED_AT = NOW - LANGY_HEARTBEAT_GRACE_MS;
const context: EventSubscriberContext = {
  tenantId: "ignored_context_project",
  aggregateId: "ignored_context_conversation",
};

function makeEvent(
  overrides: Partial<LangyConversationProcessingEvent> = {},
): LangyConversationProcessingEvent {
  return {
    id: "evt_b",
    aggregateId: "conv_1",
    aggregateType: "langy_conversation",
    tenantId: "project_1",
    createdAt: ACCEPTED_AT,
    occurredAt: ACCEPTED_AT,
    type: LANGY_CONVERSATION_EVENT_TYPES.AGENT_TURN_ACCEPTED,
    version: LANGY_CONVERSATION_EVENT_VERSIONS.AGENT_TURN_ACCEPTED,
    data: { conversationId: "conv_1", turnId: "turn_1" },
    ...overrides,
  } as LangyConversationProcessingEvent;
}

function makeRecord(
  overrides: Partial<LangyConversationLivenessRecord> = {},
): LangyConversationLivenessRecord {
  return {
    cursor: { acceptedAt: ACCEPTED_AT, eventId: "evt_b" },
    status: LANGY_CONVERSATION_STATUS.RUNNING,
    currentTurnId: "turn_1",
    lastActivityAtMs: NOW - 1_000,
    ...overrides,
  };
}

function makeHandoff(overrides: Partial<LangyTurnHandoff> = {}): LangyTurnHandoff {
  return {
    projectId: "project_1",
    conversationId: "conv_1",
    turnId: "turn_1",
    actorUserId: "user_1",
    prompt: "prompt",
    system: "system",
    credentials: {
      llmVirtualKey: "vk",
      langwatchEndpoint: "https://langwatch.test",
      gatewayBaseUrl: "https://gateway.test/v1",
      organizationId: "org_1",
    },
    runToken: "run_token",
    ...overrides,
  };
}

type LivenessDeps = Parameters<typeof createAgentTurnLivenessSubscriber>[0];

/** A double typed by the dependency interface, keeping its mocks' own types for assertions. */
function fixtureOf<Api extends object>() {
  return <Mocks extends Partial<Api>>(mocks: Mocks): Api & Mocks =>
    createApiFixture<Api>(mocks) as Api & Mocks;
}

function makeDeps(params?: {
  conversation?: LangyConversationLivenessRecord;
  liveness?: { present: boolean; stale: boolean; lastBeatAt: number | null };
  handoff?: LangyTurnHandoff | null;
  turnState?: "held" | "undelivered" | "unknown";
}) {
  return {
    conversations: fixtureOf<LivenessDeps["conversations"]>()({
      getById: vi.fn().mockResolvedValue(params?.conversation ?? makeRecord()),
    }),
    buffer: fixtureOf<LivenessDeps["buffer"]>()({
      liveness: vi.fn().mockResolvedValue(
        params?.liveness ?? {
          present: false,
          stale: true,
          lastBeatAt: null,
        },
      ),
      appendStatus: vi.fn().mockResolvedValue(undefined),
      markError: vi.fn().mockResolvedValue(undefined),
      markEnd: vi.fn().mockResolvedValue(undefined),
    }),
    handoffStore: fixtureOf<LivenessDeps["handoffStore"]>()({
      read: vi
        .fn()
        .mockResolvedValue(
          params?.handoff ? { kind: "hit", handoff: params.handoff } : { kind: "miss" },
        ),
    }),
    turnDispatch: fixtureOf<LivenessDeps["turnDispatch"]>()({
      dispatchTurn: vi.fn().mockResolvedValue(undefined),
    }),
    recordHandoff: fixtureOf<LivenessDeps["recordHandoff"]>()({
      recordTurnHandoff: vi.fn().mockResolvedValue(undefined),
    }),
    failTurn: fixtureOf<LivenessDeps["failTurn"]>()({
      failTurn: vi.fn().mockResolvedValue(undefined),
    }),
    turnHolder: fixtureOf<LivenessDeps["turnHolder"]>()({
      turnState: vi.fn().mockResolvedValue(params?.turnState ?? "unknown"),
    }),
    clock: () => NOW,
  };
}

describe("agent turn liveness subscriber", () => {
  it("configures one delayed, tenant-scoped timer per conversation turn", () => {
    const subscriber = createAgentTurnLivenessSubscriber(makeDeps());
    const event = makeEvent({
      tenantId: createTenantId("project_2"),
      aggregateId: "conv_2",
    });

    expect(subscriber.options?.delay).toBe(LANGY_HEARTBEAT_GRACE_MS);
    const deduplication = subscriber.options?.deduplication;
    expect(typeof deduplication).toBe("object");
    if (typeof deduplication !== "object") throw new Error("unreachable: asserted above");
    expect(deduplication.makeId(event)).toBe("langy-liveness:project_2:conv_2:turn_1");
    expect(deduplication.ttlMs).toBe(LANGY_HEARTBEAT_GRACE_MS * 2);
  });

  it("uses a fresh Postgres read scoped by the committed tenant and aggregate", async () => {
    const deps = makeDeps({
      liveness: { present: true, stale: false, lastBeatAt: NOW },
    });
    const subscriber = createAgentTurnLivenessSubscriber(deps);
    const event = makeEvent({
      tenantId: createTenantId("project_2"),
      aggregateId: "conv_2",
    });

    await expect(subscriber.handle(event, context)).rejects.toBeInstanceOf(DispatchError);

    expect(deps.conversations.getById).toHaveBeenCalledWith({
      projectId: "project_2",
      conversationId: "conv_2",
    });
    expect(deps.buffer.liveness).toHaveBeenCalledWith({
      conversationId: "conv_2",
      turnId: "turn_1",
      now: NOW,
      graceMs: LANGY_HEARTBEAT_GRACE_MS,
    });
  });

  it("retries before deciding when the fresh projection cursor is behind", async () => {
    const deps = makeDeps({
      conversation: makeRecord({
        cursor: { acceptedAt: ACCEPTED_AT, eventId: "evt_a" },
      }),
    });
    const subscriber = createAgentTurnLivenessSubscriber(deps);

    await expect(subscriber.handle(makeEvent(), context)).rejects.toThrow(
      "langyConversation has not projected event evt_b yet",
    );
    expect(deps.buffer.liveness).not.toHaveBeenCalled();
  });

  it("retries the delivery while the conversation is not folded yet", async () => {
    const deps = makeDeps();
    deps.conversations.getById.mockRejectedValue(
      new NotFoundError("langy_conversation_not_found", {
        resource: "Langy conversation",
        id: "conv_1",
      }),
    );
    const subscriber = createAgentTurnLivenessSubscriber(deps);

    await expect(subscriber.handle(makeEvent(), context)).rejects.toThrow(
      "langyConversation has not projected event",
    );
    expect(deps.buffer.liveness).not.toHaveBeenCalled();
  });

  it("lets a conversation read failure other than not-found through", async () => {
    const deps = makeDeps();
    deps.conversations.getById.mockRejectedValue(new Error("postgres down"));
    const subscriber = createAgentTurnLivenessSubscriber(deps);

    await expect(subscriber.handle(makeEvent(), context)).rejects.toThrow("postgres down");
  });

  it("re-arms another check instead of going quiet when the heartbeat is healthy", async () => {
    const deps = makeDeps({
      liveness: { present: true, stale: false, lastBeatAt: NOW },
    });
    const subscriber = createAgentTurnLivenessSubscriber(deps);

    const error = await subscriber
      .handle(makeEvent(), context)
      .then(() => null)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DispatchError);
    expect((error as DispatchError).retryable).toBe(true);
    expect((error as DispatchError).retryAfterMs).toBe(LANGY_HEARTBEAT_GRACE_MS);
    expect(deps.handoffStore.read).not.toHaveBeenCalled();
    expect(deps.turnDispatch.dispatchTurn).not.toHaveBeenCalled();
    expect(deps.failTurn.failTurn).not.toHaveBeenCalled();
  });

  it.each([
    makeRecord({ status: LANGY_CONVERSATION_STATUS.IDLE, currentTurnId: null }),
    makeRecord({ currentTurnId: "turn_2" }),
  ])("does nothing for a terminal or superseded turn", async (conversation) => {
    const deps = makeDeps({ conversation });
    const subscriber = createAgentTurnLivenessSubscriber(deps);

    await subscriber.handle(makeEvent(), context);

    expect(deps.buffer.liveness).not.toHaveBeenCalled();
    expect(deps.turnDispatch.dispatchTurn).not.toHaveBeenCalled();
    expect(deps.failTurn.failTurn).not.toHaveBeenCalled();
  });

  /** @scenario "The completed branch has one owner for each effect" */
  it("re-dispatches a recently stalled turn and throws for queue retry", async () => {
    const deps = makeDeps({ handoff: makeHandoff() });
    const subscriber = createAgentTurnLivenessSubscriber(deps);

    await expect(subscriber.handle(makeEvent(), context)).rejects.toBeInstanceOf(DispatchError);
    expect(deps.turnDispatch.dispatchTurn).toHaveBeenCalledWith({
      projectId: "project_1",
      conversationId: "conv_1",
      turnId: "turn_1",
    });
    expect(deps.buffer.appendStatus).toHaveBeenCalledOnce();
    expect(deps.failTurn.failTurn).not.toHaveBeenCalled();
  });

  /** @scenario "A turn whose worker restarted slower than the stall window is revived" */
  it("revives a turn stalled past the stall window while its handoff is parked", async () => {
    const deps = makeDeps({
      conversation: makeRecord({
        lastActivityAtMs: NOW - LANGY_HEARTBEAT_GRACE_MS * 3 - 1,
      }),
      handoff: makeHandoff({ resumeToken: "opaque-resume", resumeParkedAt: NOW - 60_000 }),
    });
    const subscriber = createAgentTurnLivenessSubscriber(deps);

    await expect(subscriber.handle(makeEvent(), context)).rejects.toBeInstanceOf(DispatchError);

    expect(deps.turnDispatch.dispatchTurn).toHaveBeenCalledWith({
      projectId: "project_1",
      conversationId: "conv_1",
      turnId: "turn_1",
    });
    expect(deps.buffer.markError).not.toHaveBeenCalled();
    expect(deps.failTurn.failTurn).not.toHaveBeenCalled();
  });

  /** @scenario "A worker that died without a checkpoint is still failed after the stall window" */
  it("fails a turn stalled past the stall window whose handoff carries no checkpoint", async () => {
    const deps = makeDeps({
      conversation: makeRecord({
        lastActivityAtMs: NOW - LANGY_HEARTBEAT_GRACE_MS * 3 - 1,
      }),
      handoff: makeHandoff(),
    });
    const subscriber = createAgentTurnLivenessSubscriber(deps);

    await subscriber.handle(makeEvent(), context);

    expect(deps.turnDispatch.dispatchTurn).not.toHaveBeenCalled();
    const [failure] = deps.failTurn.failTurn.mock.calls[0] ?? [];
    expect(JSON.parse((failure as { error: string }).error).code).toBe("langy_worker_stopped");
  });

  /** @scenario "A silent turn its worker still holds is not failed" */
  it("re-arms instead of failing a silent turn its worker still holds", async () => {
    const deps = makeDeps({
      conversation: makeRecord({ lastActivityAtMs: NOW - LANGY_HEARTBEAT_GRACE_MS * 40 }),
      handoff: makeHandoff(),
      turnState: "held",
    });
    const subscriber = createAgentTurnLivenessSubscriber(deps);

    const error = await subscriber
      .handle(makeEvent(), context)
      .then(() => null)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DispatchError);
    expect((error as DispatchError).retryable).toBe(true);
    expect((error as DispatchError).retryAfterMs).toBe(LANGY_HEARTBEAT_GRACE_MS);
    expect(deps.turnHolder.turnState).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project_1",
        conversationId: "conv_1",
        turnId: "turn_1",
      }),
    );
    expect(deps.failTurn.failTurn).not.toHaveBeenCalled();
    expect(deps.turnDispatch.dispatchTurn).not.toHaveBeenCalled();
  });

  /** @scenario "An answer the worker could not deliver fails as undelivered" */
  it("fails a turn whose finished answer was never delivered as undelivered", async () => {
    const deps = makeDeps({
      conversation: makeRecord({ lastActivityAtMs: NOW - LANGY_HEARTBEAT_GRACE_MS * 40 }),
      handoff: makeHandoff(),
      turnState: "undelivered",
    });
    const subscriber = createAgentTurnLivenessSubscriber(deps);

    await subscriber.handle(makeEvent(), context);

    const [failure] = deps.failTurn.failTurn.mock.calls[0] ?? [];
    expect(JSON.parse((failure as { error: string }).error).code).toBe(
      "langy_turn_result_undelivered",
    );
  });

  /** @scenario "A checkpoint no worker took in time waits for the next message" */
  it("keeps a checkpoint no worker took before its handoff lapses for the next message", async () => {
    const deps = makeDeps({
      conversation: makeRecord({
        lastActivityAtMs: NOW - LANGY_HEARTBEAT_GRACE_MS * 10,
      }),
      handoff: makeHandoff({
        resumeToken: "opaque-resume",
        resumeParkedAt: NOW - LANGY_HANDOFF_TTL_SECONDS * 1000 + LANGY_HEARTBEAT_GRACE_MS,
      }),
    });
    const subscriber = createAgentTurnLivenessSubscriber(deps);

    await subscriber.handle(makeEvent(), context);

    expect(deps.recordHandoff.recordTurnHandoff).toHaveBeenCalledWith({
      projectId: "project_1",
      conversationId: "conv_1",
      turnId: "turn_1",
      token: "opaque-resume",
    });
    expect(deps.buffer.markEnd).toHaveBeenCalledWith({
      conversationId: "conv_1",
      turnId: "turn_1",
    });
    expect(deps.turnDispatch.dispatchTurn).not.toHaveBeenCalled();
    expect(deps.failTurn.failTurn).not.toHaveBeenCalled();
  });

  /** @scenario "A revived turn its worker still holds keeps running past the revival window" */
  it("re-arms instead of expiring a checkpoint its revived worker still holds", async () => {
    const deps = makeDeps({
      conversation: makeRecord({ lastActivityAtMs: NOW - LANGY_HEARTBEAT_GRACE_MS * 10 }),
      handoff: makeHandoff({
        resumeToken: "opaque-resume",
        resumeParkedAt: NOW - LANGY_HANDOFF_TTL_SECONDS * 1000 + LANGY_HEARTBEAT_GRACE_MS,
      }),
      turnState: "held",
    });
    const subscriber = createAgentTurnLivenessSubscriber(deps);

    const error = await subscriber
      .handle(makeEvent(), context)
      .then(() => null)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DispatchError);
    expect((error as DispatchError).retryable).toBe(true);
    expect(deps.recordHandoff.recordTurnHandoff).not.toHaveBeenCalled();
    expect(deps.buffer.markEnd).not.toHaveBeenCalled();
    expect(deps.failTurn.failTurn).not.toHaveBeenCalled();
  });

  describe("given a revived turn whose worker took the checkpoint and went silent", () => {
    const takenCheckpoint = (turnState: "unknown" | "undelivered") =>
      makeDeps({
        conversation: makeRecord({ lastActivityAtMs: NOW - LANGY_HEARTBEAT_GRACE_MS * 10 }),
        handoff: makeHandoff(),
        turnState,
      });

    /** @scenario "A revived turn whose worker died is failed, not resumed from its old checkpoint" */
    it("fails it as a stopped worker and never resumes the taken checkpoint", async () => {
      const deps = takenCheckpoint("unknown");

      await createAgentTurnLivenessSubscriber(deps).handle(makeEvent(), context);

      const [failure] = deps.failTurn.failTurn.mock.calls[0] ?? [];
      expect(JSON.parse((failure as { error: string }).error).code).toBe("langy_worker_stopped");
      expect(deps.recordHandoff.recordTurnHandoff).not.toHaveBeenCalled();
      expect(deps.turnDispatch.dispatchTurn).not.toHaveBeenCalled();
    });

    /** @scenario "A revived turn whose worker died is failed, not resumed from its old checkpoint" */
    it("fails it as undelivered when the worker finished but could not deliver", async () => {
      const deps = takenCheckpoint("undelivered");

      await createAgentTurnLivenessSubscriber(deps).handle(makeEvent(), context);

      const [failure] = deps.failTurn.failTurn.mock.calls[0] ?? [];
      expect(JSON.parse((failure as { error: string }).error).code).toBe(
        "langy_turn_result_undelivered",
      );
      expect(deps.recordHandoff.recordTurnHandoff).not.toHaveBeenCalled();
    });
  });

  it("never dispatches a handoff from another tenant or aggregate", async () => {
    const deps = makeDeps({
      handoff: makeHandoff({ projectId: "project_other" }),
    });
    const subscriber = createAgentTurnLivenessSubscriber(deps);

    await expect(subscriber.handle(makeEvent(), context)).rejects.toBeInstanceOf(DispatchError);

    expect(deps.turnDispatch.dispatchTurn).not.toHaveBeenCalled();
  });

  it("fails a stalled turn rather than dispatching a handoff from another tenant", async () => {
    const deps = makeDeps({
      conversation: makeRecord({
        lastActivityAtMs: NOW - LANGY_LIVENESS.HEARTBEAT_GRACE_MS * 3 - 1,
      }),
      handoff: makeHandoff({ projectId: "project_other" }),
    });
    const subscriber = createAgentTurnLivenessSubscriber(deps);

    await subscriber.handle(makeEvent(), context);

    expect(deps.turnDispatch.dispatchTurn).not.toHaveBeenCalled();
    expect(deps.failTurn.failTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project_1",
        conversationId: "conv_1",
      }),
    );
  });

  describe("when the heartbeat lapsed and there is nothing to revive the turn with", () => {
    /** @scenario A turn still doing work is not failed because its heartbeat lapsed */
    it("leaves a turn that is still recording activity running, and re-arms", async () => {
      const deps = makeDeps({ handoff: null });
      const subscriber = createAgentTurnLivenessSubscriber(deps);

      const error = await subscriber
        .handle(makeEvent(), context)
        .then(() => null)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(DispatchError);
      expect((error as DispatchError).retryable).toBe(true);
      expect((error as DispatchError).retryAfterMs).toBe(LANGY_LIVENESS.HEARTBEAT_GRACE_MS);
      expect(deps.failTurn.failTurn).not.toHaveBeenCalled();
      expect(deps.buffer.markError).not.toHaveBeenCalled();
      expect(deps.turnDispatch.dispatchTurn).not.toHaveBeenCalled();
    });

    /** @scenario A turn that really stalled with nothing to revive it is failed */
    /** @scenario "A stalled response with no answer to carry fails distinctly" */
    it("fails a turn that has recorded no activity past the stall window", async () => {
      const deps = makeDeps({
        conversation: makeRecord({
          lastActivityAtMs: NOW - LANGY_LIVENESS.HEARTBEAT_GRACE_MS * 3 - 1,
        }),
        handoff: null,
      });
      const subscriber = createAgentTurnLivenessSubscriber(deps);

      await subscriber.handle(makeEvent(), context);

      expect(deps.turnDispatch.dispatchTurn).not.toHaveBeenCalled();
      const [failure] = deps.failTurn.failTurn.mock.calls[0] ?? [];
      expect(JSON.parse((failure as { error: string }).error).code).toBe("langy_worker_stopped");
    });
  });

  describe("when the timer fires after the turn it was armed for is no longer the running one", () => {
    const stoodDown = (deps: ReturnType<typeof makeDeps>) => {
      expect(deps.failTurn.failTurn).not.toHaveBeenCalled();
      expect(deps.buffer.markError).not.toHaveBeenCalled();
      expect(deps.turnDispatch.dispatchTurn).not.toHaveBeenCalled();
      expect(deps.buffer.liveness).not.toHaveBeenCalled();
    };

    /** @scenario "The liveness timer stands down when the turn already completed" */
    it("re-reads the conversation and, finding it idle, does nothing", async () => {
      const deps = makeDeps({
        conversation: makeRecord({
          status: LANGY_CONVERSATION_STATUS.IDLE,
          currentTurnId: null,
        }),
      });
      const subscriber = createAgentTurnLivenessSubscriber(deps);

      await expect(subscriber.handle(makeEvent(), context)).resolves.toBeUndefined();

      expect(deps.conversations.getById).toHaveBeenCalledTimes(1);
      stoodDown(deps);
    });

    /** @scenario "The liveness timer stands down when a newer turn superseded the armed one" */
    it("leaves the newer turn running and does not fail the old one", async () => {
      const deps = makeDeps({ conversation: makeRecord({ currentTurnId: "turn_2" }) });
      const subscriber = createAgentTurnLivenessSubscriber(deps);

      await expect(subscriber.handle(makeEvent(), context)).resolves.toBeUndefined();

      stoodDown(deps);
    });
  });
});
