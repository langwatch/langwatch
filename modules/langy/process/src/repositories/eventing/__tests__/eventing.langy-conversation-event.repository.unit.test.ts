/**
 * The conversation's events, read through eventing's read seat in every role.
 * @vitest-environment node
 * @see specs/langy/langy-delete-confirmation.feature
 * @see modules/langy/specs/langy-unattended-turn.feature
 */
import { createTenantId } from "@langwatch/eventing";
import { LANGY_CONVERSATION_EVENT_TYPES } from "@langwatch/langy-contract";
import { describe, expect, it } from "vitest";

import { LangyConversationService } from "../../../features/conversation/services/langy-conversation.service.ts";
import { LiveLangyRepositories } from "../../live/live.langy.repositories.ts";
import { EventingLangyConversationEventRepository } from "../eventing.langy-conversation-event.repository.ts";

const QUERY = {
  aggregateId: "conv-1",
  context: { tenantId: createTenantId("project-1") },
  aggregateType: "langy_conversation",
  occurredAtFromMs: 0,
} as const;

const accepted = {
  id: "evt-1",
  type: LANGY_CONVERSATION_EVENT_TYPES.AGENT_TURN_ACCEPTED,
  occurredAt: 100,
  createdAt: 110,
  data: { conversationId: "conv-1", turnId: "turn-1" },
};
const cardShown = {
  id: "evt-2",
  type: LANGY_CONVERSATION_EVENT_TYPES.USER_WAIT_STARTED,
  occurredAt: 200,
  createdAt: 210,
  data: {
    conversationId: "conv-1",
    turnId: "turn-1",
    waitId: "wait-1",
    kind: "question",
    expiresAt: 9_000,
    questions: [
      {
        question: 'Delete evaluator "Tone checker" (…city)?',
        header: "Confirm",
        options: [{ label: "Yes, delete" }, { label: "No, keep it" }],
      },
    ],
  },
};
const foreign = { id: "evt-3", type: "lw.other.thing_happened", occurredAt: 300, createdAt: 310 };

/** The seat an api and a worker are both handed, over a fixed log. */
function repositoryOver(stored: readonly unknown[]) {
  const asked: unknown[] = [];
  const repository = EventingLangyConversationEventRepository.create({
    eventReadSeat: {
      findAggregateEvents: async (input) => {
        asked.push(input);
        return stored as never;
      },
    },
  });
  return { repository, asked };
}

describe("EventingLangyConversationEventRepository", () => {
  /** @scenario "A wait for a turn reads the answer from the conversation's event log" */
  it("reads the conversation's own stream for its tenant", async () => {
    const { repository, asked } = repositoryOver([accepted, cardShown]);

    const events = await repository.getEventsOccurredSince(QUERY);

    expect(events.map((event) => event.id)).toEqual(["evt-1", "evt-2"]);
    expect(asked).toEqual([
      { tenantId: "project-1", aggregateType: "langy_conversation", aggregateId: "conv-1" },
    ]);
  });

  it("keeps the events at or after the lower bound", async () => {
    const { repository, asked } = repositoryOver([accepted, cardShown]);

    const events = await repository.getEventsOccurredSince({ ...QUERY, occurredAtFromMs: 200 });

    expect(events.map((event) => event.id)).toEqual(["evt-2"]);
    expect(asked).toEqual([expect.objectContaining({ occurredAtFromMs: 200 })]);
  });

  it("keeps only events the conversation aggregate declared", async () => {
    const { repository } = repositoryOver([accepted, foreign, null, "text"]);

    const events = await repository.getEventsOccurredSince(QUERY);

    expect(events.map((event) => event.id)).toEqual(["evt-1"]);
  });
});

describe("LiveLangyRepositories", () => {
  /** @scenario "The panel reads the waiting card from the process that serves it" */
  it("reads the waiting card's event through the seat every role is handed", async () => {
    const repositories = LiveLangyRepositories.create({
      prisma: {} as never,
      redis: {} as never,
      clickhouse: {} as never,
      rateLimiter: {} as never,
      eventReadSeat: {
        findAggregateEvents: async () => [accepted, cardShown] as never,
      } as never,
    });
    const conversations = LangyConversationService.create({
      commands: {} as never,
      repository: {
        getVisibleById: async () => ({ id: "conv-1", projectId: "project-1", userId: "user-1" }),
      } as never,
      events: repositories.conversationEvents,
    });

    const { waits } = await conversations.getLocalRecord({
      projectId: "project-1",
      conversationId: "conv-1",
      userId: "user-1",
    });

    expect(waits).toMatchObject([
      {
        waitId: "wait-1",
        status: "pending",
        questions: [{ options: [{ label: "Yes, delete" }, { label: "No, keep it" }] }],
      },
    ]);
  });
});
