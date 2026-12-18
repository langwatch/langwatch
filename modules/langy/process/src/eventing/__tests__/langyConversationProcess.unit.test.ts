import {
  type ProcessDefinition,
  buildProcessDefinition,
  buildProcessManager,
  InMemoryProcessStore,
  ProcessManagerService,
  type ProcessRef,
} from "@langwatch/eventing";
import { beforeEach, describe, expect, it } from "vitest";

import { createStubLangyEffectPorts } from "../../app/__tests__/langy.fixture.ts";
import type { LangyConversationProcessState } from "../langy-conversation-process.schemas.ts";
import {
  LANGY_CONVERSATION_PROCESS_NAME,
  LANGY_PROCESS_INTENT_TYPES,
} from "../langy-conversation-process.schemas.ts";
import type { LangyConversationProcessingEvent } from "../langy-conversation-state.projection.ts";
import { langyConversationProcess } from "../langy-conversation.process.ts";
import {
  agentRespondedEvent,
  agentResponseFailedEvent,
  agentTurnAcceptedEvent,
  CONVERSATION_ID,
  conversationArchivedEvent,
  conversationRenamedEvent,
  conversationStartedEvent,
  handoffConsumedEvent,
  handoffPendingEvent,
  memberMessageQueuedEvent,
  messageRecordedEvent,
  PROJECT_ID,
  planUpdatedEvent,
  queuedMessageDroppedEvent,
  SENTINELS,
  T0,
  titleGeneratedEvent,
  toLangyProcessEnvelope,
  toolCallInitiatedEvent,
  toolCallSucceededEvent,
} from "./langyEventFixtures.ts";

/**
 * The EXACT definition the runtime mounts — built through the pipeline's own
 * `langyConversationProcess` applier and `buildProcessDefinition`, so these
 * tests cover the generated evolve, not a re-implementation.
 */
const langyConversationProcessDefinition = buildProcessDefinition(
  buildProcessManager<LangyConversationProcessingEvent>({
    name: LANGY_CONVERSATION_PROCESS_NAME,
    applier: langyConversationProcess(createStubLangyEffectPorts().ports),
  }).config,
) as ProcessDefinition<LangyConversationProcessState>;

const ref: ProcessRef = {
  processName: LANGY_CONVERSATION_PROCESS_NAME,
  projectId: PROJECT_ID,
  processKey: CONVERSATION_ID,
};

describe("LangyConversationProcess", () => {
  let store: InMemoryProcessStore;
  let service: ProcessManagerService<LangyConversationProcessState>;

  beforeEach(() => {
    store = InMemoryProcessStore.createForTesting();
    service = new ProcessManagerService({
      definition: langyConversationProcessDefinition,
      store,
    });
  });

  async function deliver(events: LangyConversationProcessingEvent[]) {
    const results = [];
    for (const event of events) {
      results.push(
        await service.handleEvent({
          envelope: toLangyProcessEnvelope(event),
          now: event.occurredAt,
        }),
      );
    }
    return results;
  }

  /** started conversation + user message + agent turn started at T0+10s */
  function startedTurnHistory(turnId = "turn_1") {
    return [
      conversationStartedEvent({ id: "evt_conv", occurredAt: T0 }),
      messageRecordedEvent({ id: "evt_msg", occurredAt: T0 + 1_000 }),
      agentTurnAcceptedEvent({
        id: `evt_started_${turnId}`,
        occurredAt: T0 + 10_000,
        turnId,
      }),
    ];
  }

  async function state(): Promise<LangyConversationProcessState> {
    const instance = await store.findByRef<LangyConversationProcessState>({
      ref,
    });
    expect(instance).not.toBeNull();
    return instance!.state;
  }

  describe("given an ordered conversation event stream", () => {
    describe("when the agent starts a turn", () => {
      beforeEach(async () => {
        await deliver(startedTurnHistory());
      });

      /** @scenario "A started turn creates one process intent" */
      it("records the turn as running", async () => {
        expect(await state()).toMatchObject({
          currentTurnId: "turn_1",
          turnStatus: "running",
        });
      });

      /** @scenario "A started turn creates one process intent" */
      it("records exactly one typed worker-dispatch intent", async () => {
        const messages = await store.findMessagesByRef({ ref });
        const dispatches = messages.filter(
          (m) => m.intentType === LANGY_PROCESS_INTENT_TYPES.WORKER_DISPATCH,
        );
        expect(dispatches).toHaveLength(1);
        expect(dispatches[0]).toMatchObject({
          messageKey: `process:${CONVERSATION_ID}:dispatch:turn_1`,
          payload: {
            conversationId: CONVERSATION_ID,
            turnId: "turn_1",
            resumeFromTurnId: null,
          },
        });
      });
    });

    describe("when durable tool and plan activity arrives in order", () => {
      /** @scenario "Durable activity alone cannot decide worker liveness" */
      it("makes no process decision from turn-progress events", async () => {
        await deliver(startedTurnHistory());
        const runningState = await state();

        await deliver([
          toolCallInitiatedEvent({
            id: "evt_tool_init",
            occurredAt: T0 + 15_000,
            turnId: "turn_1",
          }),
          toolCallSucceededEvent({
            id: "evt_tool_ok",
            occurredAt: T0 + 20_000,
            turnId: "turn_1",
          }),
          planUpdatedEvent({
            id: "evt_plan",
            occurredAt: T0 + 25_000,
            turnId: "turn_1",
          }),
        ]);

        expect(await state()).toEqual(runningState);
        const messages = await store.findMessagesByRef({ ref });
        expect(messages.map((m) => m.messageKey)).toEqual([
          `process:${CONVERSATION_ID}:dispatch:turn_1`,
        ]);
      });
    });

    describe("when the turn completes", () => {
      beforeEach(async () => {
        await deliver([
          ...startedTurnHistory(),
          agentRespondedEvent({
            id: "evt_done",
            occurredAt: T0 + 30_000,
            turnId: "turn_1",
          }),
        ]);
      });

      it("finalizes the turn", async () => {
        expect(await state()).toMatchObject({
          currentTurnId: null,
          turnStatus: "completed",
        });
      });

      it("records one title intent for the derived-placeholder title", async () => {
        const titles = (await store.findMessagesByRef({ ref })).filter(
          (m) => m.intentType === LANGY_PROCESS_INTENT_TYPES.GENERATE_TITLE,
        );
        expect(titles).toHaveLength(1);
        expect(titles[0]).toMatchObject({
          messageKey: `process:${CONVERSATION_ID}:title:turn_1`,
          payload: { conversationId: CONVERSATION_ID, turnId: "turn_1" },
        });
      });

      it("evaluated the whole stream into an ordered intent sequence", async () => {
        const messages = await store.findMessagesByRef({ ref });
        expect(messages.map((m) => m.messageKey)).toEqual([
          `process:${CONVERSATION_ID}:dispatch:turn_1`,
          `process:${CONVERSATION_ID}:title:turn_1`,
        ]);
      });
    });
  });

  describe("given liveness is out of this pilot", () => {
    it("never schedules a wake-up across the whole turn lifecycle", async () => {
      await deliver([
        ...startedTurnHistory(),
        toolCallInitiatedEvent({
          id: "evt_tool_init",
          occurredAt: T0 + 15_000,
          turnId: "turn_1",
        }),
        agentRespondedEvent({
          id: "evt_done",
          occurredAt: T0 + 30_000,
          turnId: "turn_1",
        }),
      ]);

      const instance = await store.findByRef({ ref });
      expect(instance?.nextWakeAt).toBeNull();
      const wakes = await store.findDueWakes({
        now: Number.MAX_SAFE_INTEGER,
        limit: 100,
      });
      expect(wakes).toEqual([]);
    });

    it("decides nothing from a forged wake token, even at the current revision", async () => {
      await deliver(startedTurnHistory());
      const instance = await store.findByRef({ ref });
      const before = await state();

      const result = await service.handleWake({
        wake: { ref, revision: instance!.revision, wakeAt: T0 + 60_000 },
        now: T0 + 60_000,
      });

      expect(result.outcome).toBe("committed");
      expect(await state()).toEqual(before);
      const messages = await store.findMessagesByRef({ ref });
      expect(messages.map((m) => m.messageKey)).toEqual([
        `process:${CONVERSATION_ID}:dispatch:turn_1`,
      ]);
    });

    /** @scenario "The completed branch has one owner for each effect" */
    it("emits no fail-turn or redispatch intent, ever", async () => {
      await deliver([
        ...startedTurnHistory(),
        // A turn that never completes — exactly the case the old liveness
        // logic would have re-dispatched and then failed.
      ]);

      const messages = await store.findMessagesByRef({ ref });
      expect(messages).toHaveLength(1);
      expect(messages[0]?.intentType).toBe(LANGY_PROCESS_INTENT_TYPES.WORKER_DISPATCH);
      const intentTypes = Object.values(LANGY_PROCESS_INTENT_TYPES);
      expect(intentTypes.some((t) => t.includes("fail"))).toBe(false);
    });
  });

  describe("given duplicate event delivery", () => {
    /** @scenario "Duplicate process delivery does not duplicate work" */
    it("consumes a redelivered agent-response-started event once", async () => {
      await deliver(startedTurnHistory());
      const [redelivery] = await deliver([
        agentTurnAcceptedEvent({
          id: "evt_started_turn_1",
          occurredAt: T0 + 10_000,
          turnId: "turn_1",
        }),
      ]);

      expect(redelivery?.outcome).toBe("duplicateEvent");
      const dispatches = (await store.findMessagesByRef({ ref })).filter(
        (m) => m.intentType === LANGY_PROCESS_INTENT_TYPES.WORKER_DISPATCH,
      );
      expect(dispatches).toHaveLength(1);
    });

    it("keeps exactly one title intent when the terminal event is redelivered", async () => {
      const done = agentRespondedEvent({
        id: "evt_done",
        occurredAt: T0 + 30_000,
        turnId: "turn_1",
      });
      await deliver([...startedTurnHistory(), done]);
      const [redelivery] = await deliver([done]);

      expect(redelivery?.outcome).toBe("duplicateEvent");
      const titles = (await store.findMessagesByRef({ ref })).filter(
        (m) => m.intentType === LANGY_PROCESS_INTENT_TYPES.GENERATE_TITLE,
      );
      expect(titles).toHaveLength(1);
    });
  });

  describe("given automatic titling is a one-shot at the first successful turn", () => {
    function turnCycle(turn: number, at: number) {
      return [
        agentTurnAcceptedEvent({
          id: `evt_started_turn_${turn}`,
          occurredAt: at,
          turnId: `turn_${turn}`,
        }),
        agentRespondedEvent({
          id: `evt_done_turn_${turn}`,
          occurredAt: at + 1_000,
          turnId: `turn_${turn}`,
        }),
      ];
    }

    it("titles the first successful turn even after an earlier failed turn", async () => {
      await deliver([
        conversationStartedEvent({ id: "evt_conv", occurredAt: T0 }),
        agentTurnAcceptedEvent({
          id: "evt_started_turn_1",
          occurredAt: T0 + 1_000,
          turnId: "turn_1",
        }),
        agentResponseFailedEvent({
          id: "evt_failed_turn_1",
          occurredAt: T0 + 2_000,
          turnId: "turn_1",
        }),
        ...turnCycle(2, T0 + 3_000),
      ]);

      const titles = (await store.findMessagesByRef({ ref })).filter(
        (m) => m.intentType === LANGY_PROCESS_INTENT_TYPES.GENERATE_TITLE,
      );
      expect(titles.map((m) => m.messageKey)).toEqual([`process:${CONVERSATION_ID}:title:turn_2`]);
    });

    /** @scenario "Automatic title generation occurs only at the first logical completion" */
    it("does not title a second successful turn while the first request is still in flight", async () => {
      // title:turn_1 was requested but title_generated has not landed yet —
      // titleSource is still "derived". The one-shot latch must hold.
      await deliver([
        conversationStartedEvent({ id: "evt_conv", occurredAt: T0 }),
        ...turnCycle(1, T0 + 1_000),
        ...turnCycle(2, T0 + 3_000),
      ]);

      const titles = (await store.findMessagesByRef({ ref })).filter(
        (m) => m.intentType === LANGY_PROCESS_INTENT_TYPES.GENERATE_TITLE,
      );
      expect(titles.map((m) => m.messageKey)).toEqual([`process:${CONVERSATION_ID}:title:turn_1`]);
    });

    /** @scenario "Automatic title generation occurs only at the first logical completion" */
    it("never retitles once titleSource is auto, regardless of later turns", async () => {
      const events: LangyConversationProcessingEvent[] = [
        conversationStartedEvent({ id: "evt_conv", occurredAt: T0 }),
        ...turnCycle(1, T0 + 1_000),
        titleGeneratedEvent({
          id: "evt_title_auto",
          occurredAt: T0 + 2_500,
          turnId: "turn_1",
        }),
      ];
      for (let turn = 2; turn <= 5; turn++) {
        events.push(...turnCycle(turn, T0 + turn * 2_000));
      }
      await deliver(events);

      expect((await state()).titleSource).toBe("auto");
      const titles = (await store.findMessagesByRef({ ref })).filter(
        (m) => m.intentType === LANGY_PROCESS_INTENT_TYPES.GENERATE_TITLE,
      );
      expect(titles.map((m) => m.messageKey)).toEqual([`process:${CONVERSATION_ID}:title:turn_1`]);
    });

    /** @scenario "A manual title remains authoritative" */
    it("records no automatic title after the user renamed the conversation", async () => {
      await deliver([
        conversationStartedEvent({ id: "evt_conv", occurredAt: T0 }),
        conversationRenamedEvent({ id: "evt_rename", occurredAt: T0 + 1_000 }),
        ...turnCycle(1, T0 + 2_000),
      ]);

      expect((await state()).titleSource).toBe("user");
      const titles = (await store.findMessagesByRef({ ref })).filter(
        (m) => m.intentType === LANGY_PROCESS_INTENT_TYPES.GENERATE_TITLE,
      );
      expect(titles).toHaveLength(0);
    });

    /** @scenario "A title chosen at creation is never replaced by a generated one" */
    it("records no automatic title for a conversation created with a title", async () => {
      await deliver([
        conversationStartedEvent({
          id: "evt_conv",
          occurredAt: T0,
          title: "Getting started",
        }),
        ...turnCycle(1, T0 + 1_000),
      ]);

      expect((await state()).titleSource).toBe("user");
      const titles = (await store.findMessagesByRef({ ref })).filter(
        (m) => m.intentType === LANGY_PROCESS_INTENT_TYPES.GENERATE_TITLE,
      );
      expect(titles).toHaveLength(0);
    });

    /** @scenario "A run conversation keeps the title it was started with" */
    it("records no automatic title for a run conversation started with its title", async () => {
      await deliver([
        conversationStartedEvent({
          id: "evt_conv",
          occurredAt: T0,
          title: "Daily insights - Costs - 2026-10-09",
          origin: "run",
        }),
        ...turnCycle(1, T0 + 1_000),
      ]);

      expect((await state()).titleSource).toBe("user");
      const titles = (await store.findMessagesByRef({ ref })).filter(
        (m) => m.intentType === LANGY_PROCESS_INTENT_TYPES.GENERATE_TITLE,
      );
      expect(titles).toHaveLength(0);
    });
  });

  describe("given a shutdown handoff (ADR-048)", () => {
    beforeEach(async () => {
      await deliver([
        ...startedTurnHistory(),
        handoffPendingEvent({
          id: "evt_handoff",
          occurredAt: T0 + 12_000,
          turnId: "turn_1",
        }),
      ]);
    });

    it("returns the conversation to idle without failing the handed-off turn", async () => {
      expect(await state()).toMatchObject({
        currentTurnId: null,
        turnStatus: "idle",
        pendingHandoffTurnId: "turn_1",
      });
      const messages = await store.findMessagesByRef({ ref });
      expect(messages.map((m) => m.messageKey)).toEqual([
        `process:${CONVERSATION_ID}:dispatch:turn_1`,
      ]);
    });

    it("threads the handed-off turn id into the next dispatch intent, by reference only", async () => {
      await deliver([
        agentTurnAcceptedEvent({
          id: "evt_started_turn_2",
          occurredAt: T0 + 20_000,
          turnId: "turn_2",
        }),
      ]);

      const dispatches = (await store.findMessagesByRef({ ref })).filter(
        (m) => m.messageKey === `process:${CONVERSATION_ID}:dispatch:turn_2`,
      );
      expect(dispatches[0]?.payload).toMatchObject({
        turnId: "turn_2",
        resumeFromTurnId: "turn_1",
      });
    });

    it("clears the pending handoff once consumed", async () => {
      await deliver([
        handoffConsumedEvent({
          id: "evt_handoff_consumed",
          occurredAt: T0 + 19_000,
          turnId: "turn_2",
        }),
        agentTurnAcceptedEvent({
          id: "evt_started_turn_2",
          occurredAt: T0 + 20_000,
          turnId: "turn_2",
        }),
      ]);

      expect((await state()).pendingHandoffTurnId).toBeNull();
      const dispatches = (await store.findMessagesByRef({ ref })).filter(
        (m) => m.messageKey === `process:${CONVERSATION_ID}:dispatch:turn_2`,
      );
      expect(dispatches[0]?.payload).toMatchObject({ resumeFromTurnId: null });
    });
  });

  describe("given the conversation was archived", () => {
    it("dispatches nothing for later turn events", async () => {
      await deliver([
        ...startedTurnHistory(),
        conversationArchivedEvent({
          id: "evt_archive",
          occurredAt: T0 + 12_000,
        }),
        agentTurnAcceptedEvent({
          id: "evt_started_after_archive",
          occurredAt: T0 + 13_000,
          turnId: "turn_2",
        }),
      ]);

      expect((await state()).archived).toBe(true);
      const dispatches = (await store.findMessagesByRef({ ref })).filter(
        (m) => m.intentType === LANGY_PROCESS_INTENT_TYPES.WORKER_DISPATCH,
      );
      expect(dispatches.map((m) => m.messageKey)).toEqual([
        `process:${CONVERSATION_ID}:dispatch:turn_1`,
      ]);
    });
  });

  describe("given a failed turn lifecycle", () => {
    it("terminalizes on agent-response-failed without emitting intents", async () => {
      await deliver([
        ...startedTurnHistory(),
        agentResponseFailedEvent({
          id: "evt_failed",
          occurredAt: T0 + 30_000,
          turnId: "turn_1",
        }),
      ]);

      expect(await state()).toMatchObject({
        currentTurnId: null,
        turnStatus: "failed",
      });
      const messages = await store.findMessagesByRef({ ref });
      expect(messages.map((m) => m.messageKey)).toEqual([
        `process:${CONVERSATION_ID}:dispatch:turn_1`,
      ]);
    });
  });

  describe("given redelivery of canonical history", () => {
    const history = () => [
      ...startedTurnHistory(),
      toolCallInitiatedEvent({
        id: "evt_tool_init",
        occurredAt: T0 + 15_000,
        turnId: "turn_1",
      }),
      agentRespondedEvent({
        id: "evt_done",
        occurredAt: T0 + 30_000,
        turnId: "turn_1",
      }),
    ];

    it("redelivering the whole history to the live store folds nothing twice", async () => {
      await deliver(history());
      const before = await store.findByRef({ ref });
      const messagesBefore = await store.findMessagesByRef({ ref });

      const results = await deliver(history());

      expect(results.every((r) => r.outcome === "duplicateEvent")).toBe(true);
      expect(await store.findByRef({ ref })).toEqual(before);
      expect(await store.findMessagesByRef({ ref })).toEqual(messagesBefore);
    });
  });

  describe("given events full of conversation content and secrets", () => {
    it("persists no content, credentials, or tokens in process state or outbox rows", async () => {
      await deliver([
        ...startedTurnHistory(),
        toolCallInitiatedEvent({
          id: "evt_tool_init",
          occurredAt: T0 + 15_000,
          turnId: "turn_1",
        }),
        planUpdatedEvent({
          id: "evt_plan",
          occurredAt: T0 + 16_000,
          turnId: "turn_1",
        }),
        handoffPendingEvent({
          id: "evt_handoff",
          occurredAt: T0 + 17_000,
          turnId: "turn_1",
        }),
        conversationRenamedEvent({ id: "evt_rename", occurredAt: T0 + 18_000 }),
        agentTurnAcceptedEvent({
          id: "evt_started_turn_2",
          occurredAt: T0 + 19_000,
          turnId: "turn_2",
        }),
        agentResponseFailedEvent({
          id: "evt_failed_turn_2",
          occurredAt: T0 + 60_000,
          turnId: "turn_2",
        }),
      ]);

      const persisted = JSON.stringify({
        instance: await store.findByRef({ ref }),
        messages: await store.findMessagesByRef({ ref }),
      });
      for (const sentinel of Object.values(SENTINELS)) {
        expect(persisted).not.toContain(sentinel);
      }
    });
  });

  describe("given members' posts queued on the server (ADR-232 decision 9)", () => {
    async function queuedStarts() {
      const messages = await store.findMessagesByRef({ ref });
      return messages
        .filter((m) => m.intentType === LANGY_PROCESS_INTENT_TYPES.START_QUEUED_TURN)
        .map((m) => m.payload);
    }

    const queue = (turnId: string, userId: string, at: number) =>
      memberMessageQueuedEvent({ id: `evt_queued_${turnId}`, occurredAt: at, turnId, userId });

    describe("when two posts queue behind a running turn", () => {
      beforeEach(async () => {
        await deliver([
          ...startedTurnHistory(),
          queue("turn_a", "user_a", T0 + 11_000),
          queue("turn_b", "user_b", T0 + 12_000),
        ]);
      });

      /** @scenario "Queued posts start one at a time, oldest first, each as its own author" */
      it("starts neither while the turn runs, and keeps them oldest first, ids only", async () => {
        expect(await queuedStarts()).toEqual([]);
        expect((await state()).queuedTurns).toEqual([
          { turnId: "turn_a", userId: "user_a" },
          { turnId: "turn_b", userId: "user_b" },
        ]);
      });

      /** @scenario "Queued posts start one at a time, oldest first, each as its own author" */
      it("starts the older post as its author once the turn ends, then the newer one", async () => {
        await deliver([
          agentRespondedEvent({ id: "evt_done_1", occurredAt: T0 + 20_000, turnId: "turn_1" }),
        ]);
        expect(await queuedStarts()).toEqual([
          { conversationId: CONVERSATION_ID, turnId: "turn_a", userId: "user_a" },
        ]);

        await deliver([
          agentTurnAcceptedEvent({
            id: "evt_started_a",
            occurredAt: T0 + 21_000,
            turnId: "turn_a",
          }),
        ]);
        expect(await queuedStarts()).toHaveLength(1);
        expect((await state()).queuedTurns).toEqual([{ turnId: "turn_b", userId: "user_b" }]);

        await deliver([
          agentRespondedEvent({ id: "evt_done_a", occurredAt: T0 + 30_000, turnId: "turn_a" }),
        ]);
        expect(await queuedStarts()).toEqual([
          { conversationId: CONVERSATION_ID, turnId: "turn_a", userId: "user_a" },
          { conversationId: CONVERSATION_ID, turnId: "turn_b", userId: "user_b" },
        ]);
      });

      /** @scenario "A queued post whose author has left is dropped and the next one starts" */
      it("starts the newer post when the older one is dropped", async () => {
        await deliver([
          agentRespondedEvent({ id: "evt_done_1", occurredAt: T0 + 20_000, turnId: "turn_1" }),
          queuedMessageDroppedEvent({
            id: "evt_dropped_a",
            occurredAt: T0 + 21_000,
            turnId: "turn_a",
            userId: "user_a",
          }),
        ]);

        expect(await queuedStarts()).toEqual([
          { conversationId: CONVERSATION_ID, turnId: "turn_a", userId: "user_a" },
          { conversationId: CONVERSATION_ID, turnId: "turn_b", userId: "user_b" },
        ]);
        expect((await state()).queuedTurns).toEqual([{ turnId: "turn_b", userId: "user_b" }]);
      });

      /** @scenario "Archiving a conversation clears its queue" */
      it("clears the queue on archive, so neither post ever starts", async () => {
        await deliver([
          conversationArchivedEvent({ id: "evt_archived", occurredAt: T0 + 15_000 }),
          agentRespondedEvent({ id: "evt_done_1", occurredAt: T0 + 20_000, turnId: "turn_1" }),
        ]);

        expect((await state()).queuedTurns).toEqual([]);
        expect(await queuedStarts()).toEqual([]);
      });
    });

    describe("when the running turn fails or is stopped", () => {
      /** @scenario "A queued post starts when the running turn fails or is stopped" */
      it("starts the queued post after a failure", async () => {
        await deliver([
          ...startedTurnHistory(),
          queue("turn_a", "user_a", T0 + 11_000),
          agentResponseFailedEvent({
            id: "evt_failed_1",
            occurredAt: T0 + 20_000,
            turnId: "turn_1",
          }),
        ]);

        expect(await queuedStarts()).toEqual([
          { conversationId: CONVERSATION_ID, turnId: "turn_a", userId: "user_a" },
        ]);
      });

      /** @scenario "A queued post starts when the running turn fails or is stopped" */
      it("starts the queued post after a stop", async () => {
        await deliver([
          ...startedTurnHistory(),
          queue("turn_a", "user_a", T0 + 11_000),
          agentRespondedEvent({
            id: "evt_stopped_1",
            occurredAt: T0 + 20_000,
            turnId: "turn_1",
            outcome: "stopped",
          }),
        ]);

        expect(await queuedStarts()).toEqual([
          { conversationId: CONVERSATION_ID, turnId: "turn_a", userId: "user_a" },
        ]);
      });
    });

    describe("when the post lands after the running turn already ended", () => {
      /** @scenario "A post queued after the turn ended starts at once" */
      it("starts it at once", async () => {
        await deliver([
          ...startedTurnHistory(),
          agentRespondedEvent({ id: "evt_done_1", occurredAt: T0 + 20_000, turnId: "turn_1" }),
          queue("turn_a", "user_a", T0 + 21_000),
        ]);

        expect(await queuedStarts()).toEqual([
          { conversationId: CONVERSATION_ID, turnId: "turn_a", userId: "user_a" },
        ]);
      });

      it("asks once while that start is still in flight, however many posts land", async () => {
        await deliver([
          conversationStartedEvent({ id: "evt_conv", occurredAt: T0 }),
          queue("turn_a", "user_a", T0 + 1_000),
          queue("turn_b", "user_b", T0 + 2_000),
        ]);

        expect(await queuedStarts()).toEqual([
          { conversationId: CONVERSATION_ID, turnId: "turn_a", userId: "user_a" },
        ]);
      });
    });
  });
});
