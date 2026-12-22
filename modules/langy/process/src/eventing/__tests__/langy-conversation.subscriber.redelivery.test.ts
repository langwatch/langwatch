/**
 * Redelivery contract for the three Langy conversation subscribers, required by the `eventing-
 * subscriber-idempotency` architecture rule.
 */
import { createTenantId, type EventSubscriberContext } from "@langwatch/eventing";
import {
  LANGY_CONVERSATION_EVENT_TYPES,
  LANGY_CONVERSATION_EVENT_VERSIONS,
  LANGY_CONVERSATION_STATUS,
} from "@langwatch/langy-contract";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import type { LangyConversationProcessingEvent } from "../langy-conversation-state.projection.ts";
import type { LangyConversationLivenessRecord } from "../langy-conversation.subscriber.ts";
import {
  createAgentTurnLivenessSubscriber,
  createLangyConversationUpdateBroadcastSubscriber,
  createLangyTurnAdmissionLifecycleSubscriber,
} from "../langy-conversation.subscriber.ts";

const OCCURRED_AT = 1_752_600_000_000;
const PROJECT_ID = "project_1";
const CONVERSATION_ID = "conv_1";
const TURN_ID = "turn_1";

/** The subscribers read the envelope, never this; it is the framework's. */
const context: EventSubscriberContext = {
  tenantId: "ignored_context_project",
  aggregateId: "ignored_context_conversation",
};

type EventBody<E = LangyConversationProcessingEvent> = E extends LangyConversationProcessingEvent
  ? Pick<E, "type" | "version" | "data">
  : never;

function makeEvent(
  body: EventBody = {
    type: LANGY_CONVERSATION_EVENT_TYPES.AGENT_TURN_ACCEPTED,
    version: LANGY_CONVERSATION_EVENT_VERSIONS.AGENT_TURN_ACCEPTED,
    data: { conversationId: CONVERSATION_ID, turnId: TURN_ID, questionParts: [] },
  },
): LangyConversationProcessingEvent {
  return {
    id: "evt_1",
    aggregateId: CONVERSATION_ID,
    aggregateType: "langy_conversation",
    tenantId: createTenantId(PROJECT_ID),
    createdAt: OCCURRED_AT,
    occurredAt: OCCURRED_AT,
    ...body,
  };
}

const cursorAt = (eventId: string) => ({ acceptedAt: OCCURRED_AT, eventId });

describe("agentTurnLiveness redelivery", () => {
  describe("given a turn stalled past the maximum", () => {
    it("fails the turn once, because the failure moves the conversation off it", async () => {
      const event = makeEvent();
      // The projection the subscriber reads. `failTurn` is what production
      // advances it, so the fake advances it here: after the failure the
      // conversation is no longer RUNNING on this turn, which is precisely the
      // condition the handler re-reads on the second delivery.
      let record: LangyConversationLivenessRecord = {
        cursor: cursorAt("evt_1"),
        status: LANGY_CONVERSATION_STATUS.RUNNING,
        currentTurnId: TURN_ID,
        lastActivityAtMs: null,
      };
      const failTurn = vi.fn(async () => {
        record = { ...record, status: "failed", currentTurnId: null };
      });
      const subscriber = createAgentTurnLivenessSubscriber({
        conversations: { getById: vi.fn(async () => record) },
        buffer: {
          liveness: vi.fn(async () => ({ stale: true })),
          appendStatus: vi.fn(async () => undefined),
          markError: vi.fn(async () => undefined),
          markEnd: vi.fn(async () => undefined),
        },
        failTurn: { failTurn },
        handoffStore: { read: vi.fn(async () => ({ kind: "miss" as const })) },
        turnHolder: { turnState: vi.fn(async () => "unknown" as const) },
        turnDispatch: { dispatchTurn: vi.fn(async () => undefined) },
        recordHandoff: { recordTurnHandoff: vi.fn(async () => undefined) },
        clock: () => OCCURRED_AT,
      });

      await subscriber.handle!(event, context);
      await subscriber.handle!(event, context);

      expect(failTurn).toHaveBeenCalledTimes(1);
    });
  });

  describe("given the conversation has already moved to a later turn", () => {
    it("does nothing at all, so an old delivery cannot fail the current turn", async () => {
      const failTurn = vi.fn(async () => undefined);
      const dispatchTurn = vi.fn(async () => undefined);
      const subscriber = createAgentTurnLivenessSubscriber({
        conversations: {
          getById: vi.fn(async () => ({
            cursor: cursorAt("evt_1"),
            status: LANGY_CONVERSATION_STATUS.RUNNING,
            currentTurnId: "turn_2",
            lastActivityAtMs: null,
          })),
        },
        buffer: {
          liveness: vi.fn(async () => ({ stale: true })),
          appendStatus: vi.fn(async () => undefined),
          markError: vi.fn(async () => undefined),
          markEnd: vi.fn(async () => undefined),
        },
        failTurn: { failTurn },
        handoffStore: { read: vi.fn(async () => ({ kind: "miss" as const })) },
        turnHolder: { turnState: vi.fn(async () => "unknown" as const) },
        turnDispatch: { dispatchTurn },
        recordHandoff: { recordTurnHandoff: vi.fn(async () => undefined) },
        clock: () => OCCURRED_AT,
      });

      await subscriber.handle!(makeEvent(), context);
      await subscriber.handle!(makeEvent(), context);

      expect(failTurn).not.toHaveBeenCalled();
      expect(dispatchTurn).not.toHaveBeenCalled();
    });
  });
});

describe("langyConversationUpdateBroadcast redelivery", () => {
  it("sends the identical invalidation both times", async () => {
    const broadcastToTenant = vi.fn(async () => undefined);
    const subscriber = createLangyConversationUpdateBroadcastSubscriber({
      conversations: {
        getById: vi.fn(async () => ({
          cursor: cursorAt("evt_1"),
          ownerUserId: "user_1",
          isShared: false,
          visibility: "private",
        })),
      },
      broadcast: { broadcastToTenant },
    });
    const event = makeEvent({
      type: LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_STARTED,
      version: LANGY_CONVERSATION_EVENT_VERSIONS.CONVERSATION_STARTED,
      data: { conversationId: CONVERSATION_ID, userId: "user_1" },
    });

    await subscriber.handle!(event, context);
    await subscriber.handle!(event, context);

    // Two messages, one meaning. The assertion is on the payload rather than the
    // call count, because a client that applies this twice must land where it
    // landed the first time — which holds only while the message names a cursor
    // instead of describing a change.
    expect(broadcastToTenant).toHaveBeenCalledTimes(2);
    const [first, second] = broadcastToTenant.mock.calls;
    expect(second).toEqual(first);
  });
});

describe("langyTurnAdmissionLifecycle redelivery", () => {
  let confirmAccepted: Mock<() => Promise<undefined>>;
  let release: Mock<() => Promise<undefined>>;
  let subscriber: ReturnType<typeof createLangyTurnAdmissionLifecycleSubscriber>;

  beforeEach(() => {
    confirmAccepted = vi.fn(async () => undefined);
    release = vi.fn(async () => undefined);
    subscriber = createLangyTurnAdmissionLifecycleSubscriber({
      admissions: { confirmAccepted, release },
    });
  });

  it("confirms the same turn on both deliveries rather than a different one", async () => {
    const event = makeEvent();

    await subscriber.handle!(event, context);
    await subscriber.handle!(event, context);

    const expected = {
      projectId: PROJECT_ID,
      conversationId: CONVERSATION_ID,
      turnId: TURN_ID,
    };
    expect(confirmAccepted).toHaveBeenCalledTimes(2);
    expect(confirmAccepted).toHaveBeenNthCalledWith(1, expected);
    expect(confirmAccepted).toHaveBeenNthCalledWith(2, expected);
    expect(release).not.toHaveBeenCalled();
  });

  it("releases the same turn on both deliveries of a terminal event", async () => {
    const event = makeEvent({
      type: LANGY_CONVERSATION_EVENT_TYPES.AGENT_RESPONDED,
      version: LANGY_CONVERSATION_EVENT_VERSIONS.AGENT_RESPONDED,
      data: {
        conversationId: CONVERSATION_ID,
        turnId: TURN_ID,
        messageId: "message_1",
        role: "assistant",
        parts: [],
        outcome: "completed",
      },
    });

    await subscriber.handle!(event, context);
    await subscriber.handle!(event, context);

    const expected = {
      projectId: PROJECT_ID,
      conversationId: CONVERSATION_ID,
      turnId: TURN_ID,
    };
    expect(release).toHaveBeenNthCalledWith(1, expected);
    expect(release).toHaveBeenNthCalledWith(2, expected);
    expect(confirmAccepted).not.toHaveBeenCalled();
  });
});
