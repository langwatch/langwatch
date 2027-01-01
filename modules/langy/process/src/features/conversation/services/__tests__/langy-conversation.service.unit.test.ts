import { REHYDRATION_WINDOW_MS } from "@langwatch/eventing";
import {
  LANGY_CONVERSATION_EVENT_TYPES,
  LANGY_CONVERSATION_EVENT_VERSIONS,
  LangyConversationIdUnadoptableError,
  LangyConversationNotFoundError,
  LangyConversationNotOwnedError,
} from "@langwatch/langy-contract";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import {
  LangyAgentTurnAcceptedEventSchema,
  LangyConversationArchivedEventSchema,
  LangyConversationMetadataUpdatedEventSchema,
  LangyConversationStartedEventSchema,
  type LangyConversationProcessingEvent,
} from "../../../../eventing/langy-conversation-state.projection.ts";
import type { LangyConversationCommands } from "../../../../eventing/langy-conversation.commands.ts";
import type { LangyConversationRepository } from "../../../../repositories/langy-conversation-projection.repository.ts";
import { LangyConversationService } from "../langy-conversation.service.ts";

/** Latest-version fold row the read repository returns. */
type Row = {
  id: string;
  userId: string;
  title: string | null;
  isShared: boolean;
  status: string;
  currentTurnId: string | null;
  lastError: string | null;
  lastModel: string | null;
  messageCount: number;
  lastActivityAtMs: number;
  cursorActivityAtMs?: number | null;
  createdAtMs: number;
  origin?: string;
};

function makeRepo(
  overrides: Partial<LangyConversationRepository> = {},
): LangyConversationRepository {
  const defaults: LangyConversationRepository = {
    countUsage: vi.fn(async () => ({ turns: 0, activeUsers: 0 })),
    getVisibleById: vi.fn().mockRejectedValue(new LangyConversationNotFoundError("c1")),
    findOwnership: vi.fn(async () => "missing" as const),
    findAllForUser: vi.fn(async () => []),
    findVisibleTeamRowsByCreation: vi.fn(async () => []),
    findRecentTeamConversationIds: vi.fn(async () => []),
    findRunConversationIds: vi.fn(async () => []),
    findActiveOwnedIds: vi.fn(async () => []),
    getResumeState: vi.fn().mockRejectedValue(new LangyConversationNotFoundError("c1")),
    hasAdmittedTurn: vi.fn(async () => false),
    findCurrentTurnId: vi.fn(async () => null),
    turnExists: vi.fn(async () => false),
    findTurnOutcomeRows: vi
      .fn()
      .mockRejectedValue(new Error("findTurnOutcomeRows is not configured")),
    findConversationTurnFactRows: vi
      .fn()
      .mockRejectedValue(new Error("findConversationTurnFactRows is not configured")),
    conversationExists: vi.fn(async () => false),
  };
  return Object.assign(defaults, overrides);
}

function makeCommands(overrides?: Partial<LangyConversationCommands>): LangyConversationCommands {
  return {
    createConversation: vi.fn(async () => {}),
    forkConversation: vi.fn(async () => {}),
    recordMessage: vi.fn(async () => {}),
    importMessage: vi.fn(async () => {}),
    acceptAgentTurn: vi.fn(async () => {}),
    initiateToolCall: vi.fn(async () => {}),
    succeedToolCall: vi.fn(async () => {}),
    failToolCall: vi.fn(async () => {}),
    updatePlan: vi.fn(async () => {}),
    failAgentResponse: vi.fn(async () => {}),
    recordAgentResponse: vi.fn(async () => {}),
    archiveConversation: vi.fn(async () => {}),
    updateConversationMetadata: vi.fn(async () => {}),
    recordTurnHandoff: vi.fn(async () => {}),
    consumeTurnHandoff: vi.fn(async () => {}),
    generateConversationTitle: vi.fn(async () => {}),
    requestLocalControl: vi.fn(async () => {}),
    connectLocalWorkspace: vi.fn(async () => {}),
    disconnectLocalWorkspace: vi.fn(async () => {}),
    changeLocalPolicy: vi.fn(async () => {}),
    startUserWait: vi.fn(async () => {}),
    endUserWait: vi.fn(async () => {}),
    ...overrides,
  };
}

const row = (o: Partial<Row> = {}): Row => ({
  id: "c1",
  userId: "alice",
  title: null,
  isShared: false,
  status: "active",
  currentTurnId: null,
  lastError: null,
  lastModel: null,
  messageCount: 0,
  lastActivityAtMs: 0,
  createdAtMs: Date.parse("2026-04-01T00:00:00.000Z"),
  ...o,
});

describe("LangyConversationService", () => {
  describe("given a conversation whose create was just dispatched (projection lagging)", () => {
    // Dispatch window (#7987): a read before the row lands must wait, not say
    // "not found". The sender's admission receipt, or log evidence for a
    // non-owner, extends to the full budget; anything else exits at the grace.
    const startedEvent = (userId: string): LangyConversationProcessingEvent =>
      LangyConversationStartedEventSchema.parse({
        id: "e-start",
        aggregateId: "c1",
        aggregateType: "langy_conversation",
        tenantId: "p1",
        createdAt: 100,
        occurredAt: 90,
        type: LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_STARTED,
        version: LANGY_CONVERSATION_EVENT_VERSIONS.CONVERSATION_STARTED,
        data: { conversationId: "c1", userId },
      });
    const sharedEvent = (): LangyConversationProcessingEvent =>
      LangyConversationMetadataUpdatedEventSchema.parse({
        id: "e-shared",
        aggregateId: "c1",
        aggregateType: "langy_conversation",
        tenantId: "p1",
        createdAt: 110,
        occurredAt: 100,
        type: LANGY_CONVERSATION_EVENT_TYPES.METADATA_UPDATED,
        version: LANGY_CONVERSATION_EVENT_VERSIONS.METADATA_UPDATED,
        data: { conversationId: "c1", isShared: true },
      });
    const archivedEvent = (): LangyConversationProcessingEvent =>
      LangyConversationArchivedEventSchema.parse({
        id: "e-archived",
        aggregateId: "c1",
        aggregateType: "langy_conversation",
        tenantId: "p1",
        createdAt: 120,
        occurredAt: 110,
        type: LANGY_CONVERSATION_EVENT_TYPES.ARCHIVED,
        version: LANGY_CONVERSATION_EVENT_VERSIONS.ARCHIVED,
        data: { conversationId: "c1" },
      });
    const readerOf = (events: LangyConversationProcessingEvent[]) => ({
      getEventsOccurredSince: vi.fn(
        async (_request: {
          occurredAtFromMs: number;
        }): Promise<LangyConversationProcessingEvent[]> => events,
      ),
    });
    /** Not found for the first `misses` reads, then the row. */
    const landsAfter = (misses: number) => {
      const getVisibleById = vi.fn().mockResolvedValue(row());
      for (let i = 0; i < misses; i++) {
        getVisibleById.mockRejectedValueOnce(new LangyConversationNotFoundError("c1"));
      }
      return getVisibleById;
    };
    const neverLands = () => vi.fn().mockRejectedValue(new LangyConversationNotFoundError("c1"));
    const settle = async <T>(pending: Promise<T>) => {
      pending.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(20_000);
      return pending;
    };

    /** @scenario "A read in the dispatch window waits for the projection row" */
    it("waits the full budget on the sender's admission receipt, with no event reader", async () => {
      vi.useFakeTimers();
      try {
        // Lands on the 9th read: past the 3-attempt grace, inside the budget.
        const getVisibleById = landsAfter(8);
        const svc = LangyConversationService.create({
          commands: makeCommands(),
          repository: makeRepo({ getVisibleById, hasAdmittedTurn: vi.fn(async () => true) }),
        });
        const detail = await settle(svc.getById({ id: "c1", projectId: "p1", userId: "alice" }));
        expect(detail.id).toBe("c1");
        expect(getVisibleById).toHaveBeenCalledTimes(9);
      } finally {
        vi.useRealTimers();
      }
    });

    it("decides on the admission receipt alone and never reads the log for the sender", async () => {
      vi.useFakeTimers();
      try {
        const reader = readerOf([startedEvent("alice")]);
        const svc = LangyConversationService.create({
          commands: makeCommands(),
          repository: makeRepo({
            getVisibleById: landsAfter(8),
            hasAdmittedTurn: vi.fn(async () => true),
          }),
          events: reader,
        });
        await settle(svc.getById({ id: "c1", projectId: "p1", userId: "alice" }));
        expect(reader.getEventsOccurredSince).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it("waits the full budget for a non-owner the log shows a just-shared conversation to", async () => {
      vi.useFakeTimers();
      try {
        const getVisibleById = landsAfter(8);
        const svc = LangyConversationService.create({
          commands: makeCommands(),
          repository: makeRepo({ getVisibleById }),
          events: readerOf([startedEvent("bob"), sharedEvent()]),
        });
        const detail = await settle(svc.getById({ id: "c1", projectId: "p1", userId: "alice" }));
        expect(detail.id).toBe("c1");
        expect(getVisibleById).toHaveBeenCalledTimes(9);
      } finally {
        vi.useRealTimers();
      }
    });

    it("falls back to the admission receipt when the log read fails", async () => {
      vi.useFakeTimers();
      try {
        const hasAdmittedTurn = vi.fn(async () => true);
        const svc = LangyConversationService.create({
          commands: makeCommands(),
          repository: makeRepo({ getVisibleById: landsAfter(8), hasAdmittedTurn }),
          events: {
            getEventsOccurredSince: vi.fn(async () => {
              throw new Error("reader unavailable");
            }),
          },
        });
        const detail = await settle(svc.getById({ id: "c1", projectId: "p1", userId: "alice" }));
        expect(detail.id).toBe("c1");
      } finally {
        vi.useRealTimers();
      }
    });

    it("bounds the log read by the injected runtime clock", async () => {
      vi.useFakeTimers();
      try {
        const now = Date.parse("2026-10-01T00:00:00.000Z");
        const reader = readerOf([]);
        const svc = LangyConversationService.create({
          commands: makeCommands(),
          repository: makeRepo(),
          events: reader,
          runtime: { now: () => now, generateId: () => "id", createTurnId: () => "turn" },
        });
        await expect(
          settle(svc.getById({ id: "c1", projectId: "p1", userId: "alice" })),
        ).rejects.toMatchObject({ code: "langy_conversation_not_found" });
        expect(reader.getEventsOccurredSince.mock.calls[0]?.[0].occurredAtFromMs).toBe(
          now - 5 * 60 * 1000,
        );
      } finally {
        vi.useRealTimers();
      }
    });

    /** @scenario "An unknown conversation id is answered quickly" */
    it("an unknown id gives up at the grace and reads the log once", async () => {
      vi.useFakeTimers();
      try {
        const getVisibleById = neverLands();
        const reader = readerOf([]);
        const svc = LangyConversationService.create({
          commands: makeCommands(),
          repository: makeRepo({ getVisibleById }),
          events: reader,
        });
        await expect(
          settle(svc.getById({ id: "c-unknown", projectId: "p1", userId: "alice" })),
        ).rejects.toMatchObject({ code: "langy_conversation_not_found" });
        expect(getVisibleById).toHaveBeenCalledTimes(4);
        expect(reader.getEventsOccurredSince).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("gives up when the projection never lands inside the window", async () => {
      vi.useFakeTimers();
      try {
        const getVisibleById = neverLands();
        const svc = LangyConversationService.create({
          commands: makeCommands(),
          repository: makeRepo({ getVisibleById, hasAdmittedTurn: vi.fn(async () => true) }),
        });
        await expect(
          settle(svc.getById({ id: "c1", projectId: "p1", userId: "alice" })),
        ).rejects.toMatchObject({ code: "langy_conversation_not_found" });
        expect(getVisibleById).toHaveBeenCalledTimes(13);
      } finally {
        vi.useRealTimers();
      }
    });

    it("answers absent, foreign and archived ids on the same clock (no existence oracle)", async () => {
      // CWE-208: an id the caller may not see must cost exactly what a missing one does.
      const readCount = async (events: LangyConversationProcessingEvent[]) => {
        vi.useFakeTimers();
        try {
          const getVisibleById = neverLands();
          const svc = LangyConversationService.create({
            commands: makeCommands(),
            repository: makeRepo({ getVisibleById }),
            events: readerOf(events),
          });
          await expect(
            settle(svc.getById({ id: "c1", projectId: "p1", userId: "alice" })),
          ).rejects.toMatchObject({ code: "langy_conversation_not_found" });
          return getVisibleById.mock.calls.length;
        } finally {
          vi.useRealTimers();
        }
      };

      const absent = await readCount([]);
      const foreign = await readCount([startedEvent("bob")]);
      const archived = await readCount([startedEvent("alice"), archivedEvent()]);

      expect(foreign).toBe(absent);
      expect(archived).toBe(absent);
    });
  });

  describe("when the durable result path cross-checks a turn (turnExists)", () => {
    const triple = { projectId: "p1", conversationId: "c1", turnId: "turn-7" };
    const acceptedTurn = (turnId: string): LangyConversationProcessingEvent =>
      LangyAgentTurnAcceptedEventSchema.parse({
        id: `e-${turnId}`,
        aggregateId: "c1",
        aggregateType: "langy_conversation",
        tenantId: "p1",
        createdAt: 100,
        occurredAt: 90,
        type: LANGY_CONVERSATION_EVENT_TYPES.AGENT_TURN_ACCEPTED,
        version: LANGY_CONVERSATION_EVENT_VERSIONS.AGENT_TURN_ACCEPTED,
        data: { conversationId: "c1", turnId },
      });

    it("a projected turn is definitive — the event log is never consulted", async () => {
      const getEventsOccurredSince = vi.fn(
        async (): Promise<LangyConversationProcessingEvent[]> => [],
      );
      const svc = LangyConversationService.create({
        commands: makeCommands(),
        repository: makeRepo({ turnExists: vi.fn(async () => true) }),
        events: { getEventsOccurredSince },
      });
      expect(await svc.turnExists(triple)).toBe(true);
      expect(getEventsOccurredSince).not.toHaveBeenCalled();
    });

    it("finds the acceptance event on a projection miss — a finished answer is never discarded for projection lag", async () => {
      const svc = LangyConversationService.create({
        commands: makeCommands(),
        repository: makeRepo({ turnExists: vi.fn(async () => false) }),
        events: { getEventsOccurredSince: vi.fn(async () => [acceptedTurn("turn-7")]) },
      });
      expect(await svc.turnExists(triple)).toBe(true);
    });

    it("says no when the log has no acceptance for that turnId", async () => {
      const svc = LangyConversationService.create({
        commands: makeCommands(),
        repository: makeRepo({ turnExists: vi.fn(async () => false) }),
        events: {
          getEventsOccurredSince: vi.fn(async () => [acceptedTurn("turn-other")]),
        },
      });
      expect(await svc.turnExists(triple)).toBe(false);
    });

    it("says no without a reader, exactly as before", async () => {
      const svc = LangyConversationService.create({
        commands: makeCommands(),
        repository: makeRepo({ turnExists: vi.fn(async () => false) }),
      });
      expect(await svc.turnExists(triple)).toBe(false);
    });

    it("lets a reader failure propagate — 'cannot verify' must not read as 'verified absent'", async () => {
      const readerFailure = new Error("reader unavailable");
      const svc = LangyConversationService.create({
        commands: makeCommands(),
        repository: makeRepo({ turnExists: vi.fn(async () => false) }),
        events: {
          getEventsOccurredSince: vi.fn(async () => {
            throw readerFailure;
          }),
        },
      });
      await expect(svc.turnExists(triple)).rejects.toBe(readerFailure);
    });

    it("bounds the fallback read to a recent window instead of the whole history", async () => {
      const now = Date.parse("2026-10-01T00:00:00.000Z");
      const getEventsOccurredSince = vi.fn(async (_request: { occurredAtFromMs: number }) => [
        acceptedTurn("turn-7"),
      ]);
      const svc = LangyConversationService.create({
        commands: makeCommands(),
        repository: makeRepo({ turnExists: vi.fn(async () => false) }),
        events: { getEventsOccurredSince },
        runtime: { now: () => now, generateId: () => "id", createTurnId: () => "turn" },
      });

      expect(await svc.turnExists(triple)).toBe(true);

      const fromMs = getEventsOccurredSince.mock.calls[0]?.[0].occurredAtFromMs;
      expect(fromMs).toBeGreaterThan(0);
      expect(fromMs).toBeLessThan(now);
    });
  });

  describe("given a conversation owned by another user in the same project", () => {
    describe("when getById is called by a non-owner without share", () => {
      it("throws not-found — reported as not-found so it can't probe existence", async () => {
        // Cross-user leakage prevention: a conversation you may not see must be
        // indistinguishable from one that does not exist, or the error becomes an
        // existence oracle across users.
        const repo = makeRepo({
          getVisibleById: vi.fn().mockRejectedValue(new LangyConversationNotFoundError("c1")),
        });
        const svc = LangyConversationService.create({ commands: makeCommands(), repository: repo });
        await expect(svc.getById({ id: "c1", projectId: "p1", userId: "alice" })).rejects.toThrow(
          LangyConversationNotFoundError,
        );
      });

      it("findByIdVisible returns null for the same case", async () => {
        const repo = makeRepo({
          getVisibleById: vi.fn().mockRejectedValue(new LangyConversationNotFoundError("c1")),
        });
        const svc = LangyConversationService.create({ commands: makeCommands(), repository: repo });
        expect(
          await svc.findByIdVisible({
            id: "c1",
            projectId: "p1",
            userId: "alice",
          }),
        ).toBeNull();
      });
    });

    describe("when the conversation does not exist (or its fold is not projected yet)", () => {
      it("getById throws rather than returning an ambiguous null", async () => {
        // The bug this shape exists to kill: `null` used to mean BOTH "no such
        // conversation" and "exists but not projected yet", and the stream routes
        // 404'd on the second because it looked like the first.
        const repo = makeRepo({
          getVisibleById: vi.fn().mockRejectedValue(new LangyConversationNotFoundError("c1")),
        });
        const svc = LangyConversationService.create({ commands: makeCommands(), repository: repo });
        await expect(svc.getById({ id: "c1", projectId: "p1", userId: "alice" })).rejects.toThrow(
          LangyConversationNotFoundError,
        );
      });
    });

    describe("when the conversation is shared", () => {
      /** @scenario "A shared conversation is visible to other project members" */
      it("returns the conversation to non-owners in the same project", async () => {
        const repo = makeRepo({
          getVisibleById: vi.fn().mockResolvedValue(row({ userId: "bob", isShared: true })),
        });
        const svc = LangyConversationService.create({ commands: makeCommands(), repository: repo });
        const result = await svc.getById({
          id: "c1",
          projectId: "p1",
          userId: "alice",
        });
        expect(result).toMatchObject({
          id: "c1",
          isOwn: false,
          isShared: true,
        });
      });
    });
  });

  describe("given a delete is requested by a non-owner", () => {
    /** @scenario "A non-owner cannot archive someone else's conversation" */
    it("does not archive and returns false", async () => {
      const archiveConversation = vi.fn(async () => {});
      const repo = makeRepo({
        getVisibleById: vi.fn().mockResolvedValue(row({ userId: "bob", isShared: true })),
      });
      const svc = LangyConversationService.create({
        commands: makeCommands({ archiveConversation }),
        repository: repo,
      });
      const result = await svc.deleteById({
        id: "c1",
        projectId: "p1",
        userId: "alice",
      });
      expect(result).toBe(false);
      expect(archiveConversation).not.toHaveBeenCalled();
    });
  });

  describe("given a delete is requested by the owner", () => {
    /** @scenario "Deleting a conversation archives it rather than hard-deleting" */
    it("dispatches an archive command and returns true", async () => {
      const archiveConversation = vi.fn(async () => {});
      const repo = makeRepo({
        getVisibleById: vi.fn().mockResolvedValue(row({ userId: "alice" })),
      });
      const svc = LangyConversationService.create({
        commands: makeCommands({ archiveConversation }),
        repository: repo,
      });
      const result = await svc.deleteById({
        id: "c1",
        projectId: "p1",
        userId: "alice",
      });
      expect(result).toBe(true);
      expect(archiveConversation).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId: "p1", conversationId: "c1" }),
      );
    });
  });

  describe("given the owner renames a conversation and shares it", () => {
    /** @scenario "Renaming or sharing updates metadata via one event" */
    it("dispatches a single metadata command carrying both the title and the sharing state", async () => {
      const updateConversationMetadata = vi.fn(async () => {});
      const archiveConversation = vi.fn(async () => {});
      const recordMessage = vi.fn(async () => {});
      const repo = makeRepo({
        getVisibleById: vi.fn().mockResolvedValue(row({ userId: "alice" })),
      });
      const svc = LangyConversationService.create({
        commands: makeCommands({ updateConversationMetadata, archiveConversation, recordMessage }),
        repository: repo,
      });

      const result = await svc.updateById({
        id: "c1",
        projectId: "p1",
        userId: "alice",
        title: "trace triage",
        isShared: true,
      });

      expect(updateConversationMetadata).toHaveBeenCalledOnce();
      expect(updateConversationMetadata).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: "p1",
          conversationId: "c1",
          title: "trace triage",
          isShared: true,
          sharedById: "alice",
        }),
      );
      // Metadata travels as its own event, never as a second write on some
      // other command.
      expect(archiveConversation).not.toHaveBeenCalled();
      expect(recordMessage).not.toHaveBeenCalled();
      expect(result).toMatchObject({ title: "trace triage", isShared: true });
    });
  });

  describe("when ensureConversation is called with no id", () => {
    it("mints a fresh conversation id without writing", async () => {
      const findOwnership = vi.fn(async () => "missing" as const);
      const svc = LangyConversationService.create({
        commands: makeCommands(),
        repository: makeRepo({ findOwnership }),
      });
      const result = await svc.ensureConversation({
        projectId: "p1",
        userId: "alice",
      });
      expect(result.id).toBeTruthy();
      expect(findOwnership).not.toHaveBeenCalled();
    });
  });

  describe("when ensureConversation is called with an id owned by the caller", () => {
    it("returns the same id", async () => {
      const repo = makeRepo({
        findOwnership: vi.fn().mockResolvedValue("owned"),
      });
      const svc = LangyConversationService.create({ commands: makeCommands(), repository: repo });
      const result = await svc.ensureConversation({
        projectId: "p1",
        userId: "alice",
        conversationId: "c1",
      });
      expect(result.id).toBe("c1");
    });
  });

  describe("when ensureConversation is called with an id owned by another user", () => {
    it("throws LangyConversationNotOwnedError instead of forking a conversation", async () => {
      const repo = makeRepo({
        findOwnership: vi.fn().mockResolvedValue("other"),
      });
      const svc = LangyConversationService.create({ commands: makeCommands(), repository: repo });
      await expect(
        svc.ensureConversation({
          projectId: "p1",
          userId: "alice",
          conversationId: "c1",
        }),
      ).rejects.toBeInstanceOf(LangyConversationNotOwnedError);
    });
  });

  describe("when ensureConversation is called with a stale (archived) id", () => {
    it("mints a fresh conversation id rather than throwing", async () => {
      const repo = makeRepo({
        findOwnership: vi.fn().mockResolvedValue("missing"),
      });
      const svc = LangyConversationService.create({ commands: makeCommands(), repository: repo });
      const result = await svc.ensureConversation({
        projectId: "p1",
        userId: "alice",
        conversationId: "archived-id",
      });
      expect(result.id).not.toBe("archived-id");
      expect(result.id).toBeTruthy();
    });

    it("mints a fresh conversation id when the projection row is archived", async () => {
      const repo = makeRepo({
        findOwnership: vi.fn().mockResolvedValue("archived"),
      });
      const svc = LangyConversationService.create({ commands: makeCommands(), repository: repo });
      const result = await svc.ensureConversation({
        projectId: "p1",
        userId: "alice",
        conversationId: "archived-id",
      });
      expect(result.id).not.toBe("archived-id");
      expect(result.id).toBeTruthy();
    });
  });

  describe("when ensureConversation is asked to adopt an unknown id", () => {
    it("adopts the caller-chosen id as a new conversation", async () => {
      const repo = makeRepo({
        findOwnership: vi.fn().mockResolvedValue("missing"),
      });
      const svc = LangyConversationService.create({ commands: makeCommands(), repository: repo });
      const result = await svc.ensureConversation({
        projectId: "p1",
        userId: "alice",
        conversationId: "scenariothread_3I8C5T9e7qLkChHcSqdFitI9wjp",
        adoptUnknownId: true,
      });
      expect(result).toEqual({
        id: "scenariothread_3I8C5T9e7qLkChHcSqdFitI9wjp",
        isNew: true,
      });
    });

    it("reuses an already-adopted id on later turns without re-adopting", async () => {
      const repo = makeRepo({
        findOwnership: vi.fn().mockResolvedValue("owned"),
      });
      const svc = LangyConversationService.create({ commands: makeCommands(), repository: repo });
      const result = await svc.ensureConversation({
        projectId: "p1",
        userId: "alice",
        conversationId: "scenariothread_3I8C5T9e7qLkChHcSqdFitI9wjp",
        adoptUnknownId: true,
      });
      // An existing conversation says it is private, so its turn never asks team membership.
      expect(result).toEqual({
        id: "scenariothread_3I8C5T9e7qLkChHcSqdFitI9wjp",
        isNew: false,
        visibility: "private",
      });
    });

    it("still refuses an id owned by another user", async () => {
      const repo = makeRepo({
        findOwnership: vi.fn().mockResolvedValue("other"),
      });
      const svc = LangyConversationService.create({ commands: makeCommands(), repository: repo });
      await expect(
        svc.ensureConversation({
          projectId: "p1",
          userId: "alice",
          conversationId: "c1",
          adoptUnknownId: true,
        }),
      ).rejects.toBeInstanceOf(LangyConversationNotOwnedError);
    });

    it("throws loudly on an archived collision instead of resurrecting or minting", async () => {
      const repo = makeRepo({
        findOwnership: vi.fn().mockResolvedValue("archived"),
      });
      const svc = LangyConversationService.create({ commands: makeCommands(), repository: repo });
      await expect(
        svc.ensureConversation({
          projectId: "p1",
          userId: "alice",
          conversationId: "archived-id",
          adoptUnknownId: true,
        }),
      ).rejects.toBeInstanceOf(LangyConversationIdUnadoptableError);
    });

    it("throws loudly on an id that fails the shape gate instead of minting", async () => {
      const repo = makeRepo({
        findOwnership: vi.fn().mockResolvedValue("missing"),
      });
      const svc = LangyConversationService.create({ commands: makeCommands(), repository: repo });
      await expect(
        svc.ensureConversation({
          projectId: "p1",
          userId: "alice",
          conversationId: "bad id!", // space and punctuation
          adoptUnknownId: true,
        }),
      ).rejects.toBeInstanceOf(LangyConversationIdUnadoptableError);
    });
  });

  describe("when getAll maps rows for the conversation list", () => {
    /** @scenario "Listing conversations reads the operational projection, newest activity first" */
    it("exposes lastActivityAt and messageCount and marks ownership", async () => {
      const lastActivityAtMs = Date.parse("2026-05-01T10:00:00.000Z");
      const repo = makeRepo({
        findAllForUser: vi
          .fn()
          .mockResolvedValue([row({ title: "t", lastActivityAtMs, messageCount: 3 })]),
      });
      const svc = LangyConversationService.create({ commands: makeCommands(), repository: repo });
      const result = await svc.getAll({ projectId: "p1", userId: "alice" });
      expect(result[0]).toMatchObject({
        id: "c1",
        isOwn: true,
        lastActivityAt: Temporal.Instant.fromEpochMilliseconds(lastActivityAtMs),
        messageCount: 3,
      });
      expect(result[0]).not.toHaveProperty("status");
    });

    /** @scenario "A fork of a run conversation is a run conversation" */
    it.each([
      ["a run conversation", "run", { origin: "run" }],
      ["a chat conversation", "interactive", {}],
    ])("forks %s into a conversation whose origin is %s", async (_what, origin, named) => {
      const commands = makeCommands();
      const repo = makeRepo({
        getVisibleById: vi.fn().mockResolvedValue(row({ id: "source-1", title: "Costs", origin })),
      });
      const svc = LangyConversationService.create({ commands, repository: repo });

      const fork = await svc.forkById({ id: "source-1", projectId: "p1", userId: "alice" });

      expect(fork.conversation.origin).toBe(origin);
      const sent = vi.mocked(commands.forkConversation).mock.calls[0]![0];
      expect(sent).toMatchObject({ sourceConversationId: "source-1", userId: "alice", ...named });
      expect("origin" in sent).toBe(origin === "run");
    });

    /** @scenario "A run conversation shows in the person's history as a run" */
    it("lists a run conversation as a run beside the person's own chats", async () => {
      const repo = makeRepo({
        findAllForUser: vi
          .fn()
          .mockResolvedValue([
            row({ id: "run-1", title: "Daily insights - Costs - 2026-10-09", origin: "run" }),
            row({ id: "chat-1", origin: "interactive" }),
            row({ id: "chat-before-origins" }),
          ]),
      });
      const svc = LangyConversationService.create({ commands: makeCommands(), repository: repo });

      const result = await svc.getAll({ projectId: "p1", userId: "alice" });

      expect(result.map(({ id, origin, isOwn }) => ({ id, origin, isOwn }))).toEqual([
        { id: "run-1", origin: "run", isOwn: true },
        { id: "chat-1", origin: "interactive", isOwn: true },
        { id: "chat-before-origins", origin: "interactive", isOwn: true },
      ]);
    });

    it("falls back to createdAt when lastActivityAt is unset", async () => {
      const createdAtMs = Date.parse("2026-04-01T00:00:00.000Z");
      const repo = makeRepo({
        findAllForUser: vi.fn().mockResolvedValue([row({ lastActivityAtMs: 0, createdAtMs })]),
      });
      const svc = LangyConversationService.create({ commands: makeCommands(), repository: repo });
      const result = await svc.getAll({ projectId: "p1", userId: "alice" });
      expect(result[0]?.lastActivityAt).toEqual(
        Temporal.Instant.fromEpochMilliseconds(createdAtMs),
      );
    });
  });

  describe("when getPage reads recent conversations", () => {
    it("passes trimmed search and cursor through the tenant-scoped repository", async () => {
      const cursor = { lastActivityAtMs: 200, id: "c2" };
      const findAllForUser = vi
        .fn()
        .mockResolvedValue([
          row({ id: "c3", lastActivityAtMs: 190 }),
          row({ id: "c2", lastActivityAtMs: 180 }),
          row({ id: "c1", lastActivityAtMs: 170 }),
        ]);
      const svc = LangyConversationService.create({
        commands: makeCommands(),
        repository: makeRepo({ findAllForUser }),
      });

      const result = await svc.getPage({
        projectId: "p1",
        userId: "alice",
        limit: 2,
        cursor,
        query: "  latency  ",
      });

      expect(findAllForUser).toHaveBeenCalledWith({
        projectId: "p1",
        userId: "alice",
        teamRows: "none",
        limit: 3,
        cursor,
        query: "latency",
      });
      expect(result.items.map((item) => item.id)).toEqual(["c3", "c2"]);
      expect(result.nextCursor).toEqual({
        lastActivityAtMs: 180,
        id: "c2",
      });
    });

    it("preserves a null activity cursor and omits nextCursor on the last page", async () => {
      const svcWithMore = LangyConversationService.create({
        commands: makeCommands(),
        repository: makeRepo({
          findAllForUser: vi.fn().mockResolvedValue([
            row({
              id: "c2",
              lastActivityAtMs: 0,
              cursorActivityAtMs: null,
            }),
            row({ id: "c1" }),
          ]),
        }),
      });
      await expect(
        svcWithMore.getPage({ projectId: "p1", userId: "alice", limit: 1 }),
      ).resolves.toMatchObject({
        nextCursor: { lastActivityAtMs: null, id: "c2" },
      });

      const svcAtEnd = LangyConversationService.create({
        commands: makeCommands(),
        repository: makeRepo({
          findAllForUser: vi.fn().mockResolvedValue([row({ id: "only" })]),
        }),
      });
      await expect(
        svcAtEnd.getPage({ projectId: "p1", userId: "alice", limit: 2 }),
      ).resolves.toMatchObject({ nextCursor: null });
    });
  });

  describe("when clearAllForUser is called", () => {
    /** @scenario "Clearing memory archives all of my conversations" */
    it("archives each active owned conversation and returns the count", async () => {
      const archiveConversation = vi.fn(async () => {});
      const repo = makeRepo({
        findActiveOwnedIds: vi.fn().mockResolvedValue(["c1", "c2", "c3"]),
      });
      const svc = LangyConversationService.create({
        commands: makeCommands({ archiveConversation }),
        repository: repo,
      });
      const result = await svc.clearAllForUser({
        projectId: "p1",
        userId: "alice",
      });
      expect(result.deletedCount).toBe(3);
      expect(archiveConversation).toHaveBeenCalledTimes(3);
    });
  });

  describe("when recordSystemNotice is called", () => {
    it("dispatches one system RecordMessage command with the user and parts", async () => {
      const recordMessage = vi.fn(async () => {});
      const svc = LangyConversationService.create({
        commands: makeCommands({ recordMessage }),
        repository: makeRepo(),
      });
      await svc.recordSystemNotice({
        projectId: "p1",
        conversationId: "c1",
        userId: "alice",
        parts: [{ type: "text", text: "hi" }],
        title: "hi",
      });
      expect(recordMessage).toHaveBeenCalledTimes(1);
      expect(recordMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: "p1",
          conversationId: "c1",
          userId: "alice",
          role: "system",
          title: "hi",
        }),
      );
    });
  });

  describe("given a turn checkpointed on shutdown (ADR-048 handoff)", () => {
    describe("when the handoff token is recorded", () => {
      it("dispatches recordTurnHandoff with the opaque token", async () => {
        const recordTurnHandoff = vi.fn(async () => {});
        const svc = LangyConversationService.create({
          commands: makeCommands({ recordTurnHandoff }),
          repository: makeRepo(),
        });

        await svc.recordTurnHandoff({
          projectId: "p1",
          conversationId: "c1",
          turnId: "t1",
          token: "opaque-resume-token",
        });

        expect(recordTurnHandoff).toHaveBeenCalledTimes(1);
        expect(recordTurnHandoff).toHaveBeenCalledWith(
          expect.objectContaining({
            tenantId: "p1",
            conversationId: "c1",
            turnId: "t1",
            token: "opaque-resume-token",
          }),
        );
      });
    });

    describe("when the next turn reads the pending handoff", () => {
      it("returns the token and turn threaded off the fold, then round-trips to consume", async () => {
        const getResumeState = vi.fn(async () => ({
          pendingHandoff: { token: "opaque-resume-token", turnId: "t1" },
          runToken: null,
        }));
        const consumeTurnHandoff = vi.fn(async () => {});
        const svc = LangyConversationService.create({
          commands: makeCommands({ consumeTurnHandoff }),
          repository: makeRepo({ getResumeState }),
        });

        const pending = await svc.findPendingHandoff({
          projectId: "p1",
          conversationId: "c1",
        });
        expect(pending).toEqual({ token: "opaque-resume-token", turnId: "t1" });

        // Resume consumes the handoff, keyed on the handed-off turn.
        await svc.consumeHandoff({
          projectId: "p1",
          conversationId: "c1",
          turnId: pending!.turnId,
        });
        expect(consumeTurnHandoff).toHaveBeenCalledWith(
          expect.objectContaining({
            tenantId: "p1",
            conversationId: "c1",
            turnId: "t1",
          }),
        );
      });
    });

    describe("when there is no pending handoff", () => {
      it("returns null so the next turn cold-starts", async () => {
        const svc = LangyConversationService.create({
          commands: makeCommands(),
          repository: makeRepo(),
        });
        const pending = await svc.findPendingHandoff({
          projectId: "p1",
          conversationId: "c1",
        });
        expect(pending).toBeNull();
      });
    });
  });

  describe("given ingestAgentTurnResult, the durable HTTP-final path", () => {
    describe("when the agent posts a completed turn", () => {
      /** @scenario "The finalized response carries the whole answer as the source of truth" */
      it("dispatches recordAgentResponse carrying the turnId and assembled parts", async () => {
        const recordAgentResponse = vi.fn<LangyConversationCommands["recordAgentResponse"]>(
          async () => {},
        );
        const svc = LangyConversationService.create({
          commands: makeCommands({ recordAgentResponse }),
          repository: makeRepo(),
        });

        await svc.ingestAgentTurnResult({
          projectId: "p1",
          conversationId: "c1",
          turnId: "turn-9",
          status: "completed",
          text: "the answer",
          toolCalls: [{ id: "t1", name: "search", output: "hit" }],
        });

        expect(recordAgentResponse).toHaveBeenCalledTimes(1);
        const arg = recordAgentResponse.mock.calls[0]![0];
        // turnId rides the command — its event's idempotencyKey is derived from
        // it, so a duplicate (relay already finalized, or a retried POST) dedupes.
        expect(arg).toMatchObject({
          tenantId: "p1",
          conversationId: "c1",
          turnId: "turn-9",
          outcome: "completed",
        });
        // Tool card before prose.
        expect(arg.parts).toEqual([
          {
            type: "tool-search",
            toolCallId: "t1",
            state: "output-available",
            output: "hit",
          },
          { type: "text", text: "the answer", role: "assistant" },
        ]);
      });
    });

    describe("when the completed turn's reply carries a langy-card fence", () => {
      it("records the stamped typed part in place of the fence (ADR-060)", async () => {
        const recordAgentResponse = vi.fn<LangyConversationCommands["recordAgentResponse"]>(
          async () => {},
        );
        const svc = LangyConversationService.create({
          commands: makeCommands({ recordAgentResponse }),
          repository: makeRepo(),
        });

        await svc.ingestAgentTurnResult({
          projectId: "p1",
          conversationId: "c1",
          turnId: "turn-9",
          status: "completed",
          text: [
            "Plotted:",
            "```langy-card",
            '{"kind": "stats", "blockId": "b7", "items": [{"label": "runs", "value": 3}]}',
            "```",
          ].join("\n"),
        });

        const arg = recordAgentResponse.mock.calls[0]![0];
        // The durable event carries the DECISION, not the fence: downstream
        // (fold, browser, time travel) reads the part and never re-parses text.
        expect(arg.parts).toEqual([
          { type: "text", text: "Plotted:", role: "assistant" },
          {
            type: "langy-card",
            blockId: "b7",
            kind: "stats",
            provenance: "derived",
            card: {
              kind: "stats",
              blockId: "b7",
              items: [{ label: "runs", value: 3 }],
            },
          },
        ]);
      });
    });

    describe("when the agent posts a failed turn", () => {
      it("dispatches failAgentResponse with a serialized domain error, never raw prose", async () => {
        const failAgentResponse = vi.fn<LangyConversationCommands["failAgentResponse"]>(
          async () => {},
        );
        const svc = LangyConversationService.create({
          commands: makeCommands({ failAgentResponse }),
          repository: makeRepo(),
        });

        await svc.ingestAgentTurnResult({
          projectId: "p1",
          conversationId: "c1",
          turnId: "turn-9",
          status: "failed",
          errorCode: "session-not-found",
        });

        expect(failAgentResponse).toHaveBeenCalledTimes(1);
        const arg = failAgentResponse.mock.calls[0]![0];
        expect(arg.turnId).toBe("turn-9");
        // The stored error is a serialized SerializedHandledError (has a `kind`),
        // not the raw code — LastError is rendered on history load.
        const parsed = JSON.parse(arg.error) as { kind?: string };
        expect(parsed.kind).toBe("langy_agent_session_lost");
      });
    });

    describe("when the failed turn wrote a plan and ran calls before it failed", () => {
      /** @scenario "A failed turn keeps the plan and the calls it ran as its message" */
      it("records them as a failed agent response carrying the error", async () => {
        const recordAgentResponse = vi.fn<LangyConversationCommands["recordAgentResponse"]>(
          async () => {},
        );
        const failAgentResponse = vi.fn<LangyConversationCommands["failAgentResponse"]>(
          async () => {},
        );
        const todos = [{ content: "Wire tracing in", status: "in_progress" }];
        const svc = LangyConversationService.create({
          commands: makeCommands({ recordAgentResponse, failAgentResponse }),
          repository: makeRepo(),
          events: null,
          turnOrder: {
            readTurnOrder: vi.fn(async () => []),
            readTurnAccount: vi.fn(async () => ({
              order: [
                { kind: "text" as const, text: "Reading your agent first." },
                { kind: "tool" as const, id: "plan" },
                { kind: "tool" as const, id: "ls" },
              ],
              toolCalls: [
                { id: "plan", name: "todowrite", input: { todos }, output: "" },
                {
                  id: "ls",
                  name: "bash",
                  input: { command: "ls" },
                  output: "agent.py",
                },
              ],
              closingText: "",
            })),
          },
        });

        await svc.ingestAgentTurnResult({
          projectId: "p1",
          conversationId: "c1",
          turnId: "turn-9",
          status: "failed",
          errorCode: "session-not-found",
        });

        expect(failAgentResponse).not.toHaveBeenCalled();
        expect(recordAgentResponse).toHaveBeenCalledTimes(1);
        const arg = recordAgentResponse.mock.calls[0]![0];
        expect(arg).toMatchObject({ turnId: "turn-9", outcome: "failed" });
        expect(JSON.parse(arg.error ?? "{}")).toMatchObject({
          kind: "langy_agent_session_lost",
        });
        expect(arg.parts.map((part) => part.type)).toEqual(["text", "tool-todowrite", "tool-bash"]);
        expect(arg.parts[1]).toMatchObject({ input: { todos } });
      });
    });

    describe("when the failed turn left nothing on its stream", () => {
      it("fails the turn without a message", async () => {
        const recordAgentResponse = vi.fn<LangyConversationCommands["recordAgentResponse"]>(
          async () => {},
        );
        const failAgentResponse = vi.fn<LangyConversationCommands["failAgentResponse"]>(
          async () => {},
        );
        const svc = LangyConversationService.create({
          commands: makeCommands({ recordAgentResponse, failAgentResponse }),
          repository: makeRepo(),
          events: null,
          turnOrder: {
            readTurnOrder: vi.fn(async () => []),
            readTurnAccount: vi.fn(async () => ({
              order: [],
              toolCalls: [],
              closingText: "",
            })),
          },
        });

        await svc.ingestAgentTurnResult({
          projectId: "p1",
          conversationId: "c1",
          turnId: "turn-9",
          status: "failed",
          errorCode: "agent error",
        });

        expect(recordAgentResponse).not.toHaveBeenCalled();
        expect(failAgentResponse).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("given getEventsAfter, the tail the browser folds (ADR-059)", () => {
    // Fixtures only need to satisfy the reader port structurally.
    const makeEvents = (events: unknown[]) => ({
      getEventsOccurredSince: vi.fn(async () => events as never),
    });

    const visibleRepo = () =>
      makeRepo({
        getVisibleById: vi.fn().mockResolvedValue(row()),
      });

    const plainTurnEvent = (o: {
      id: string;
      createdAt: number;
      type?: string;
      data?: Record<string, unknown>;
    }) => ({
      id: o.id,
      aggregateId: "c1",
      aggregateType: "langy_conversation",
      tenantId: "p1",
      createdAt: o.createdAt,
      occurredAt: o.createdAt - 10,
      type: o.type ?? "lw.langy_conversation.tool_call_initiated",
      version: "2026-07-10",
      data: o.data ?? {
        conversationId: "c1",
        turnId: "t1",
        toolCallId: `tc-${o.id}`,
        toolName: "bash",
      },
    });

    describe("when the conversation is not visible to the caller", () => {
      it("throws not-found and never reads the tail, only the bounded evidence window", async () => {
        const getEventsOccurredSince = vi.fn(
          async (_request: {
            occurredAtFromMs: number;
          }): Promise<LangyConversationProcessingEvent[]> => [],
        );
        const svc = LangyConversationService.create({
          commands: makeCommands(),
          repository: makeRepo(),
          events: { getEventsOccurredSince },
        });
        await expect(
          svc.getEventsAfter({
            projectId: "p1",
            conversationId: "c1",
            userId: "alice",
            after: { acceptedAt: 0, eventId: "" },
          }),
        ).rejects.toMatchObject({ code: "langy_conversation_not_found" });

        // The tail read for `after.acceptedAt: 0` starts at 0; evidence reads start recently.
        const fromMs = getEventsOccurredSince.mock.calls.map(
          ([request]) => request.occurredAtFromMs,
        );
        expect(fromMs.length).toBeGreaterThan(0);
        expect(fromMs.every((value) => value > 0)).toBe(true);
      });
    });

    describe("when no event reader is configured", () => {
      it("answers with an honest empty tail at the caller's own cursor", async () => {
        const svc = LangyConversationService.create({
          commands: makeCommands(),
          repository: visibleRepo(),
        });
        const after = { acceptedAt: 5, eventId: "e5" };
        expect(
          await svc.getEventsAfter({
            projectId: "p1",
            conversationId: "c1",
            userId: "alice",
            after,
          }),
        ).toEqual({ events: [], cursor: after, truncated: false });
      });
    });

    describe("given a stream with events before and after the cursor", () => {
      it("returns only the strict tail, advances the cursor to its last event", async () => {
        const svc = LangyConversationService.create({
          commands: makeCommands(),
          repository: visibleRepo(),
          events: makeEvents([
            plainTurnEvent({ id: "e1", createdAt: 100 }),
            plainTurnEvent({ id: "e2", createdAt: 200 }),
            plainTurnEvent({ id: "e3", createdAt: 300 }),
          ]),
        });
        const result = await svc.getEventsAfter({
          projectId: "p1",
          conversationId: "c1",
          userId: "alice",
          after: { acceptedAt: 200, eventId: "e2" },
        });
        expect(result.events.map((e) => e.id)).toEqual(["e3"]);
        expect(result.cursor).toEqual({ acceptedAt: 300, eventId: "e3" });
        expect(result.truncated).toBe(false);
      });

      it("floors the storage read a rehydration window below the cursor, never negative", async () => {
        // The bound is on OCCURRED time while the cursor is on ACCEPT time,
        // so it must sit a full safety window below the cursor — pruning old
        // partitions without ever excluding a delayed event's occurred-at.
        const events = makeEvents([]);
        const svc = LangyConversationService.create({
          commands: makeCommands(),
          repository: visibleRepo(),
          events,
        });
        const acceptedAt = REHYDRATION_WINDOW_MS + 5_000;
        await svc.getEventsAfter({
          projectId: "p1",
          conversationId: "c1",
          userId: "alice",
          after: { acceptedAt, eventId: "e1" },
        });
        expect(events.getEventsOccurredSince).toHaveBeenCalledWith({
          aggregateId: "c1",
          context: expect.anything(),
          aggregateType: "langy_conversation",
          occurredAtFromMs: 5_000,
        });

        await svc.getEventsAfter({
          projectId: "p1",
          conversationId: "c1",
          userId: "alice",
          after: { acceptedAt: 10, eventId: "e1" },
        });
        expect(events.getEventsOccurredSince).toHaveBeenLastCalledWith({
          aggregateId: "c1",
          context: expect.anything(),
          aggregateType: "langy_conversation",
          occurredAtFromMs: 0,
        });
      });

      it("tie-breaks same-millisecond events by event id, byte-wise", async () => {
        const svc = LangyConversationService.create({
          commands: makeCommands(),
          repository: visibleRepo(),
          events: makeEvents([
            plainTurnEvent({ id: "2AAa", createdAt: 100 }),
            plainTurnEvent({ id: "2AAb", createdAt: 100 }),
          ]),
        });
        const result = await svc.getEventsAfter({
          projectId: "p1",
          conversationId: "c1",
          userId: "alice",
          after: { acceptedAt: 100, eventId: "2AAa" },
        });
        expect(result.events.map((e) => e.id)).toEqual(["2AAb"]);
      });
    });

    describe("given spine events mixed into the stream", () => {
      it("serves ONLY the turn vocabulary — a runToken can never ride the tail", async () => {
        // The security pin: conversation_started carries the server-only
        // runToken. It must be excluded by TYPE, not by field-stripping.
        const svc = LangyConversationService.create({
          commands: makeCommands(),
          repository: visibleRepo(),
          events: makeEvents([
            plainTurnEvent({
              id: "e1",
              createdAt: 100,
              type: "lw.langy_conversation.conversation_started",
              data: {
                conversationId: "c1",
                userId: "bob",
                runToken: "SECRET",
              },
            }),
            plainTurnEvent({ id: "e2", createdAt: 200 }),
          ]),
        });
        const result = await svc.getEventsAfter({
          projectId: "p1",
          conversationId: "c1",
          userId: "alice",
          after: { acceptedAt: 0, eventId: "" },
        });
        expect(result.events.map((e) => e.id)).toEqual(["e2"]);
        expect(JSON.stringify(result)).not.toContain("SECRET");
      });

      it("serves the wire envelope only — no tenant or aggregate fields", async () => {
        const svc = LangyConversationService.create({
          commands: makeCommands(),
          repository: visibleRepo(),
          events: makeEvents([plainTurnEvent({ id: "e1", createdAt: 100 })]),
        });
        const result = await svc.getEventsAfter({
          projectId: "p1",
          conversationId: "c1",
          userId: "alice",
          after: { acceptedAt: 0, eventId: "" },
        });
        expect(Object.keys(result.events[0]!).toSorted()).toEqual([
          "createdAt",
          "data",
          "id",
          "occurredAt",
          "type",
        ]);
      });
    });

    describe("given a tail beyond the response ceiling", () => {
      it("cuts at the ceiling, flags truncation, and cursors at the cut", async () => {
        const events = Array.from({ length: 1_050 }, (_, i) =>
          plainTurnEvent({
            id: `e${String(i).padStart(5, "0")}`,
            createdAt: 1_000 + i,
          }),
        );
        const svc = LangyConversationService.create({
          commands: makeCommands(),
          repository: visibleRepo(),
          events: makeEvents(events),
        });
        const result = await svc.getEventsAfter({
          projectId: "p1",
          conversationId: "c1",
          userId: "alice",
          after: { acceptedAt: 0, eventId: "" },
        });
        expect(result.truncated).toBe(true);
        expect(result.events).toHaveLength(1_000);
        const last = result.events.at(-1)!;
        expect(result.cursor).toEqual({
          acceptedAt: last.createdAt,
          eventId: last.id,
        });
      });
    });
  });

  // Two paths finish a turn and race each other: the relay's terminal frame and
  // the agent's own HTTP post. Both land here, so the turn's ordered account is
  // read HERE rather than by either caller — otherwise the record's shape would
  // depend on which of them won.
  describe("given a turn that wrote between its calls", () => {
    const account = [
      { kind: "text" as const, text: "Reading the failures first." },
      { kind: "tool" as const, id: "call-1" },
      { kind: "text" as const, text: "Now trying a tighter prompt." },
      { kind: "tool" as const, id: "call-2" },
      { kind: "text" as const, text: "Done." },
    ];
    const toolCalls = [
      { id: "call-1", name: "read", output: "{}" },
      { id: "call-2", name: "write", output: "{}" },
    ];

    const partKinds = (recordAgentResponse: ReturnType<typeof vi.fn>): string[] => {
      const [call] = recordAgentResponse.mock.calls;
      const { parts } = (call?.[0] ?? { parts: [] }) as {
        parts: { type: string; text?: string }[];
      };
      return parts.map((part) => (part.type === "text" ? `text:${part.text}` : part.type));
    };

    /** @scenario "The order does not depend on which path finished the turn" */
    it("records the paragraphs and the calls in the order they happened", async () => {
      const recordAgentResponse = vi.fn(async () => {});
      const svc = LangyConversationService.create({
        commands: makeCommands({ recordAgentResponse }),
        repository: makeRepo(),
        events: null,
        turnOrder: { readTurnOrder: vi.fn(async () => account), readTurnAccount: vi.fn() },
      });

      await svc.ingestAgentTurnResult({
        projectId: "p1",
        conversationId: "c1",
        turnId: "t1",
        status: "completed",
        text: "Done.",
        toolCalls,
      });

      expect(partKinds(recordAgentResponse)).toEqual([
        "text:Reading the failures first.",
        "tool-read",
        "text:Now trying a tighter prompt.",
        "tool-write",
        "text:Done.",
      ]);
    });

    /** @scenario "A turn whose order cannot be read is still recorded" */
    it("records the calls before the reply when the account cannot be read", async () => {
      const recordAgentResponse = vi.fn(async () => {});
      const svc = LangyConversationService.create({
        commands: makeCommands({ recordAgentResponse }),
        repository: makeRepo(),
        events: null,
        turnOrder: {
          readTurnOrder: vi.fn(async () => {
            throw new Error("redis is down");
          }),
          readTurnAccount: vi.fn(),
        },
      });

      await svc.ingestAgentTurnResult({
        projectId: "p1",
        conversationId: "c1",
        turnId: "t1",
        status: "completed",
        text: "Done.",
        toolCalls,
      });

      expect(partKinds(recordAgentResponse)).toEqual(["tool-read", "tool-write", "text:Done."]);
    });
  });
  describe("given getLocalRecord, the cards the developer's machine put up (ADR-129)", () => {
    const waitEvent = (o: {
      id: string;
      type: string;
      data: Record<string, unknown>;
      at?: number;
    }) => ({
      id: o.id,
      aggregateId: "c1",
      aggregateType: "langy_conversation",
      tenantId: "p1",
      createdAt: o.at ?? 100,
      occurredAt: o.at ?? 100,
      type: o.type,
      version: "2026-09-02",
      data: o.data,
    });

    const started = (o: {
      id: string;
      waitId: string;
      turnId?: string;
      summary?: string;
      at?: number;
    }) =>
      waitEvent({
        id: o.id,
        ...(o.at !== undefined ? { at: o.at } : {}),
        type: "lw.langy_conversation.user_wait_started",
        data: {
          conversationId: "c1",
          turnId: o.turnId ?? "t1",
          waitId: o.waitId,
          kind: "permission",
          toolCallId: `tc-${o.waitId}`,
          expiresAt: 9_000,
          permission: {
            callId: `lcc-${o.waitId}`,
            summary: o.summary ?? "pnpm typecheck",
            pattern: "pnpm *",
            reason: "not on the read-only list",
            skipOffered: true,
            workspaceName: "acme-app",
            hostname: "rogerio-mbp",
          },
        },
      });

    const ended = (o: {
      id: string;
      waitId: string;
      outcome: string;
      decision?: string;
      turnId?: string;
      at?: number;
    }) =>
      waitEvent({
        id: o.id,
        ...(o.at !== undefined ? { at: o.at } : {}),
        type: "lw.langy_conversation.user_wait_ended",
        data: {
          conversationId: "c1",
          turnId: o.turnId ?? "t1",
          waitId: o.waitId,
          kind: "permission",
          toolCallId: `tc-${o.waitId}`,
          outcome: o.outcome,
          ...(o.decision ? { decision: o.decision } : {}),
        },
      });

    const workspaceEvent = (o: { id: string; type: string; at: number }) =>
      waitEvent({
        id: o.id,
        at: o.at,
        type: o.type,
        data: { conversationId: "c1", instanceId: "lci_1", reason: "cli_exit" },
      });

    const serviceOver = (events: readonly unknown[]) =>
      LangyConversationService.create({
        commands: makeCommands(),
        repository: makeRepo({ getVisibleById: vi.fn().mockResolvedValue(row()) }),
        events: { getEventsOccurredSince: vi.fn(async () => events as never) },
      });

    describe("when the conversation is not visible to the caller", () => {
      it("reports not-found rather than the cards", async () => {
        const svc = LangyConversationService.create({
          commands: makeCommands(),
          repository: makeRepo(),
          events: {
            getEventsOccurredSince: vi.fn(async () => [] as never),
          },
        });

        await expect(
          svc.getLocalRecord({
            projectId: "p1",
            conversationId: "c1",
            userId: "alice",
          }),
        ).rejects.toThrow(LangyConversationNotFoundError);
      });
    });

    /** @scenario "Every card of the conversation is on screen again after a reload" */
    it("hands back every card of every turn with the answer it ended on", async () => {
      const svc = serviceOver([
        started({ id: "e1", waitId: "w1", at: 100 }),
        ended({
          id: "e2",
          waitId: "w1",
          outcome: "answered",
          decision: "allow_pattern",
          at: 110,
        }),
        started({
          id: "e3",
          waitId: "w2",
          turnId: "t2",
          summary: "rm -rf build",
          at: 200,
        }),
        ended({
          id: "e4",
          waitId: "w2",
          outcome: "expired",
          turnId: "t2",
          at: 210,
        }),
      ]);

      const { waits } = await svc.getLocalRecord({
        projectId: "p1",
        conversationId: "c1",
        userId: "alice",
      });

      expect(waits).toHaveLength(2);
      expect(waits[0]).toMatchObject({
        waitId: "w1",
        turnId: "t1",
        status: "answered",
        decision: "allow_pattern",
        pattern: "pnpm *",
        summary: "pnpm typecheck",
      });
      expect(waits[1]).toMatchObject({
        waitId: "w2",
        turnId: "t2",
        status: "expired",
        summary: "rm -rf build",
      });
    });

    /** @scenario "A card raised before this tab was watching still appears" */
    it("hands back a card still waiting, so a tab that adopted the turn shows it", async () => {
      const svc = serviceOver([started({ id: "e1", waitId: "w1" })]);

      const { waits } = await svc.getLocalRecord({
        projectId: "p1",
        conversationId: "c1",
        userId: "alice",
      });

      expect(waits[0]).toMatchObject({
        waitId: "w1",
        status: "pending",
        toolCallId: "tc-w1",
        hostname: "rogerio-mbp",
      });
    });

    /** @scenario "The card reads the connection off the record, not only off the stream" */
    it("says whether the folder is connected, from the record's last word", async () => {
      const connected = serviceOver([
        workspaceEvent({
          id: "e1",
          type: "lw.langy_conversation.local_workspace_connected",
          at: 100,
        }),
      ]);
      const gone = serviceOver([
        workspaceEvent({
          id: "e1",
          type: "lw.langy_conversation.local_workspace_connected",
          at: 100,
        }),
        workspaceEvent({
          id: "e2",
          type: "lw.langy_conversation.local_workspace_disconnected",
          at: 200,
        }),
      ]);
      const read = {
        projectId: "p1",
        conversationId: "c1",
        userId: "alice",
      };

      expect((await connected.getLocalRecord(read)).workspaceConnected).toBe(true);
      expect((await gone.getLocalRecord(read)).workspaceConnected).toBe(false);
    });
  });
});
