/**
 * LangyTurnStartService owns admission: it claims the durable slot before any preparation work
 * runs, and rejects fast on a busy/mismatched/replayed claim or an unconfigured model — before
 * ever touching the worker, session keys, or the acceptance command.
 */
import {
  LangyAgentUnavailableError,
  LangyConversationIdUnadoptableError,
  LangyConversationNotFoundError,
  LangyConversationNotOwnedError,
  LangyEmptyMessageError,
  LangyIdempotencyMismatchError,
  LangyModelNotConfiguredError,
  LangyTurnInProgressError,
} from "@langwatch/langy-contract";
import { describe, expect, it, vi } from "vitest";

import {
  langyTurnDeps,
  type LangyTurnDepsOverrides,
  workerCredentials,
  conversationDetail,
} from "../../../../__tests__/support/langy-turn-deps.ts";
import { LangyMemoryStore } from "../../../../repositories/memory/langy-memory.store.ts";
import { MemoryLangyTurnAdmissionRepository } from "../../../../repositories/memory/memory.langy-turn-admission.repository.ts";
import { LANGY_TEAM_READ } from "../../../../services/langy-team-read-gate.service.ts";
import type { LangyEnsuredConversation } from "../../../conversation/services/langy-conversation-lifecycle.service.ts";
import type { LangyConversationService } from "../../../conversation/services/langy-conversation.service.ts";
import { LangyTurnSharedService } from "../langy-turn-shared.service.ts";
import { LangyTurnService, type StartConversationTurnInput } from "../langy-turn.service.ts";

function makeFixture(
  over: LangyTurnDepsOverrides = {},
  findByIdVisible = vi.fn(async () => conversationDetail({ status: "idle" })),
) {
  const ensureConversation = vi.fn<LangyConversationService["ensureConversation"]>(async () => ({
    id: "conversation-1",
    isNew: false,
  }));
  const acceptTurn = vi.fn(async () => ({ turnId: "turn-1" }));
  const dispatch = vi.fn(async () => "accepted" as const);
  const claim = vi.fn(
    async ({ conversationId, turnId }: { conversationId: string; turnId: string }) => ({
      kind: "claimed" as const,
      claimToken: "claim-1",
      conversationId,
      turnId,
    }),
  );
  const commit = vi.fn(async () => undefined);
  const abort = vi.fn(async () => undefined);
  const mint = vi.fn(async () => ({ token: "session-key", apiKeyId: "key-1" }));

  const deps = langyTurnDeps({
    conversations: {
      ensureConversation,
      findByIdVisible,
      findPendingHandoff: vi.fn(async () => null),
      findRunToken: vi.fn(async () => "run-token"),
      acceptTurn,
      finalizeTurn: vi.fn(async () => ({ messageId: "message-1" })),
    },
    credentials: {
      getOrProvision: vi.fn(async () => workerCredentials({ organizationId: "organization-1" })),
      findEgressAllowlist: vi.fn(async () => null),
      resolveMirrorTier: vi.fn(async () => "content" as const),
      findModelsAllowed: vi.fn(async () => null),
    },
    models: { resolve: vi.fn(async () => ({ modelId: "openai/gpt-5-mini" })) },
    worker: {
      probe: vi.fn(async () => false),
      dispatch,
      cancel: vi.fn(async () => undefined),
      warm: vi.fn(async () => undefined),
    },
    permits: {
      check: vi.fn(async () => ({ allowed: true, resetAt: 0 })),
    },
    perDayPrCap: 5,
    sessionKeys: { mint, revoke: vi.fn(async () => undefined) },
    context: { render: vi.fn(() => null) },
    uiActionSurface: { resolve: vi.fn(async () => true) },
    skillGates: { resolveDisabled: vi.fn(async () => []) },
    metrics: { count: vi.fn() },
    admission: { claim, commit, abort, release: vi.fn(async () => undefined) },
    accessStore: {
      grant: vi.fn(async () => undefined),
      isTurnActor: vi.fn(async () => true),
    },
    handoffStore: { stash: vi.fn(async () => undefined) },
    messages: { findAllByConversation: vi.fn(async () => []) },
    ...over,
  });

  return {
    deps,
    ensureConversation,
    acceptTurn,
    dispatch,
    claim,
    commit,
    abort,
    mint,
  };
}

const input = (over: Partial<StartConversationTurnInput> = {}): StartConversationTurnInput => ({
  projectId: "project-1",
  idempotencyKey: "00000000-0000-4000-8000-000000000001",
  session: { user: { id: "user-1" } } as StartConversationTurnInput["session"],
  requestedConversationId: null,
  messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
  isRetry: false,
  turnContext: {},
  ...over,
});

describe("LangyTurnStartService", () => {
  describe("given the idempotency key is reused with different content", () => {
    it("rejects with the mismatch error instead of replaying the original send", async () => {
      const fixture = makeFixture({
        admission: {
          claim: vi.fn(async () => ({ kind: "mismatch" as const })),
          commit: vi.fn(async () => undefined),
          confirmAccepted: vi.fn(async () => undefined),
          abort: vi.fn(async () => undefined),
          release: vi.fn(async () => undefined),
        },
      });

      await expect(
        LangyTurnService.create(fixture.deps).startConversationTurn(input()),
      ).rejects.toBeInstanceOf(LangyIdempotencyMismatchError);
    });
  });

  describe("given the send carries no usable text", () => {
    it("rejects before admitting anything durable", async () => {
      const fixture = makeFixture();

      await expect(
        LangyTurnService.create(fixture.deps).startConversationTurn(
          input({ messages: [{ role: "user", parts: [] }] }),
        ),
      ).rejects.toBeInstanceOf(LangyEmptyMessageError);
      expect(fixture.claim).not.toHaveBeenCalled();
      expect(fixture.dispatch).not.toHaveBeenCalled();
    });
  });

  describe("given an authoritative busy admission", () => {
    it("rejects an authoritative busy admission before probing or minting", async () => {
      const probe = vi.fn(async () => false);
      const fixture = makeFixture({
        admission: {
          claim: vi.fn(async () => ({
            kind: "busy" as const,
            conversationId: "conversation-1",
            heldTurnId: "turn-running",
          })),
          commit: vi.fn(async () => undefined),
          confirmAccepted: vi.fn(async () => undefined),
          abort: vi.fn(async () => undefined),
          release: vi.fn(async () => undefined),
        },
        worker: {
          probe,
          dispatch: vi.fn(async () => "accepted" as const),
          cancel: vi.fn(async () => undefined),
          warm: vi.fn(async () => undefined),
        },
      });

      await expect(
        LangyTurnService.create(fixture.deps).startConversationTurn(input()),
      ).rejects.toBeInstanceOf(LangyTurnInProgressError);

      expect(probe).not.toHaveBeenCalled();
      expect(fixture.mint).not.toHaveBeenCalled();
      expect(fixture.acceptTurn).not.toHaveBeenCalled();
    });
  });

  describe("given the turn holding the conversation already ended on its live edge", () => {
    const ended = {
      readTail: vi.fn(async () => ({
        reads: [
          { id: "1-0", entry: { type: "delta" as const, text: "done" } },
          { id: "2-0", entry: { type: "end" as const } },
        ],
        lastId: "2-0",
      })),
    };
    const busy = {
      kind: "busy" as const,
      conversationId: "conversation-1",
      heldTurnId: "turn-ended",
    };

    /** @scenario A message sent right after a reply ends waits for the reply to be saved */
    it("waits for the ended turn to release the conversation, then admits the send", async () => {
      const claim = vi
        .fn()
        .mockResolvedValueOnce(busy)
        .mockResolvedValueOnce(busy)
        .mockImplementation(async ({ conversationId, turnId }) => ({
          kind: "claimed" as const,
          claimToken: "claim-1",
          conversationId,
          turnId,
        }));
      const fixture = makeFixture({
        tokenBuffer: ended,
        endedTurnWait: { waitMs: 1_000, pollMs: 1 },
        admission: {
          claim,
          commit: vi.fn(async () => undefined),
          confirmAccepted: vi.fn(async () => undefined),
          abort: vi.fn(async () => undefined),
          release: vi.fn(async () => undefined),
        },
      });

      await expect(
        LangyTurnService.create(fixture.deps).startConversationTurn(input()),
      ).resolves.toMatchObject({ conversationId: "conversation-1" });
      expect(claim).toHaveBeenCalledTimes(3);
      expect(fixture.dispatch).toHaveBeenCalledOnce();
    });

    /** @scenario A reply whose save outlasts the wait answers retry shortly, not still replying */
    it("answers retry shortly when the release outlasts the wait", async () => {
      const fixture = makeFixture({
        tokenBuffer: ended,
        endedTurnWait: { waitMs: 5, pollMs: 1 },
        admission: {
          claim: vi.fn(async () => busy),
          commit: vi.fn(async () => undefined),
          confirmAccepted: vi.fn(async () => undefined),
          abort: vi.fn(async () => undefined),
          release: vi.fn(async () => undefined),
        },
      });

      await expect(
        LangyTurnService.create(fixture.deps).startConversationTurn(input()),
      ).rejects.toBeInstanceOf(LangyAgentUnavailableError);
      expect(fixture.dispatch).not.toHaveBeenCalled();
    });

    /** @scenario A fold that still reads running for an ended turn does not refuse the send */
    it("waits for the fold of the ended turn instead of refusing the send as busy", async () => {
      const findByIdVisible = vi
        .fn()
        .mockResolvedValueOnce(
          conversationDetail({ status: "running", currentTurnId: "turn-ended" }),
        )
        .mockResolvedValueOnce(
          conversationDetail({ status: "running", currentTurnId: "turn-ended" }),
        )
        .mockResolvedValue(conversationDetail({ status: "idle" }));
      const fixture = makeFixture(
        { tokenBuffer: ended, endedTurnWait: { waitMs: 1_000, pollMs: 1 } },
        findByIdVisible,
      );

      await expect(
        LangyTurnService.create(fixture.deps).startConversationTurn(input()),
      ).resolves.toMatchObject({ conversationId: "conversation-1" });
      expect(findByIdVisible).toHaveBeenCalledTimes(3);
      expect(fixture.dispatch).toHaveBeenCalledOnce();
    });
  });

  describe("given the turn holding the conversation is still replying", () => {
    /** @scenario A send while Langy is still replying is refused at once */
    it("refuses the send as in progress without waiting", async () => {
      const claim = vi.fn(async () => ({
        kind: "busy" as const,
        conversationId: "conversation-1",
        heldTurnId: "turn-running",
      }));
      const fixture = makeFixture({
        tokenBuffer: {
          readTail: vi.fn(async () => ({
            reads: [{ id: "1-0", entry: { type: "delta" as const, text: "still going" } }],
            lastId: "1-0",
          })),
        },
        endedTurnWait: { waitMs: 1_000, pollMs: 1 },
        admission: {
          claim,
          commit: vi.fn(async () => undefined),
          confirmAccepted: vi.fn(async () => undefined),
          abort: vi.fn(async () => undefined),
          release: vi.fn(async () => undefined),
        },
      });

      await expect(
        LangyTurnService.create(fixture.deps).startConversationTurn(input()),
      ).rejects.toBeInstanceOf(LangyTurnInProgressError);
      expect(claim).toHaveBeenCalledOnce();
    });
  });

  describe("given a copy of the send is still being prepared", () => {
    /** @scenario A send that clashes with a copy still being prepared is refused as Langy unavailable */
    it("refuses before minting, accepting or dispatching", async () => {
      const twin = MemoryLangyTurnAdmissionRepository.create(LangyMemoryStore.create());
      const sent = input();
      const { turnId } = LangyTurnSharedService.create().langyTurnIdentity({
        userId: "user-1",
        idempotencyKey: sent.idempotencyKey,
        messages: sent.messages,
      });
      const first = await twin.claim({
        projectId: "project-1",
        userId: "user-1",
        idempotencyKey: sent.idempotencyKey,
        conversationId: "conversation-1",
        turnId,
      });
      expect(first.kind).toBe("claimed");
      const fixture = makeFixture({
        admission: {
          claim: twin.claim.bind(twin),
          commit: twin.commit.bind(twin),
          confirmAccepted: twin.confirmAccepted.bind(twin),
          abort: twin.abort.bind(twin),
          release: twin.release.bind(twin),
        },
      });

      await expect(
        LangyTurnService.create(fixture.deps).startConversationTurn(input()),
      ).rejects.toBeInstanceOf(LangyAgentUnavailableError);

      expect(fixture.mint).not.toHaveBeenCalled();
      expect(fixture.acceptTurn).not.toHaveBeenCalled();
      expect(fixture.dispatch).not.toHaveBeenCalled();
    });
  });

  describe("given no default model is configured", () => {
    it("fails before admission when no default model is configured", async () => {
      const fixture = makeFixture({
        models: {
          resolve: vi.fn(async () => {
            throw new LangyModelNotConfiguredError();
          }),
        },
      });

      await expect(
        LangyTurnService.create(fixture.deps).startConversationTurn(input()),
      ).rejects.toBeInstanceOf(LangyModelNotConfiguredError);
      expect(fixture.claim).not.toHaveBeenCalled();
    });
  });

  describe("given the admission replays an already-accepted claim", () => {
    it("replays the original ids without minting or dispatching a second time", async () => {
      const claim = vi
        .fn()
        .mockResolvedValueOnce({
          kind: "claimed" as const,
          claimToken: "claim-1",
          conversationId: "conversation-1",
          turnId: "turn-1",
        })
        .mockResolvedValueOnce({
          kind: "replay" as const,
          conversationId: "conversation-1",
          turnId: "turn-1",
        });
      const fixture = makeFixture({
        admission: {
          claim,
          commit: vi.fn(async () => undefined),
          confirmAccepted: vi.fn(async () => undefined),
          abort: vi.fn(async () => undefined),
          release: vi.fn(async () => undefined),
        },
      });
      const service = LangyTurnService.create(fixture.deps);

      await service.startConversationTurn(input());
      const replay = await service.startConversationTurn(input());

      expect(replay).toEqual({ conversationId: "conversation-1", turnId: "turn-1" });
      expect(fixture.mint).toHaveBeenCalledOnce();
      expect(fixture.acceptTurn).toHaveBeenCalledOnce();
      expect(fixture.dispatch).toHaveBeenCalledOnce();
    });
  });

  describe("when the first message adopts a warmed conversation id", () => {
    /** @scenario The first message adopts the warmed conversation */
    it("threads adoptUnknownId so the turn lands on the warmed aggregate", async () => {
      const fixture = makeFixture();
      fixture.ensureConversation.mockResolvedValue({
        id: "conv-warmed",
        isNew: true,
      });

      await LangyTurnService.create(fixture.deps).startConversationTurn(
        input({
          requestedConversationId: "conv-warmed",
          adoptConversationId: true,
        }),
      );

      expect(fixture.ensureConversation).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: "conv-warmed",
          adoptUnknownId: true,
        }),
      );
      expect(fixture.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: "conv-warmed" }),
      );
    });
  });

  describe("given a resent message whose claim resumes an earlier send elsewhere", () => {
    /** What the read of the earlier send's conversation answers. */
    type Landing = { answer: LangyEnsuredConversation } | { rejection: Error };

    /**
     * The claim answers with the earlier receipt's conversation, not the one this turn asked.
     * Each read asks the team answer it was handed, as the real one does, so the gate counts asks.
     */
    function reboundFixture({
      from = { id: "conversation-fresh", isNew: true },
      landing = { answer: { id: "conversation-earlier", isNew: true } },
    }: { from?: LangyEnsuredConversation; landing?: Landing } = {}) {
      const ask = vi.fn(async () => LANGY_TEAM_READ.NO_TEAM);
      const fixture = makeFixture(
        { teamGate: { ask } },
        vi.fn(async () =>
          conversationDetail({ id: from.id, visibility: from.visibility ?? "private" }),
        ),
      );
      const reads: Landing[] = [{ answer: from }, landing];
      fixture.ensureConversation.mockImplementation(async ({ team }) => {
        await team?.();
        const read = reads.shift();
        if (!read) throw new Error("the turn read a conversation more often than expected");
        if ("rejection" in read) throw read.rejection;
        return read.answer;
      });
      fixture.claim.mockImplementationOnce(async ({ turnId }) => ({
        kind: "claimed" as const,
        claimToken: "claim-1",
        conversationId: "conversation-earlier",
        turnId,
      }));
      return { ...fixture, ask };
    }

    async function expectRefused({
      fixture,
      refusal,
    }: {
      fixture: ReturnType<typeof reboundFixture>;
      refusal: new (...args: never[]) => Error;
    }) {
      await expect(
        LangyTurnService.create(fixture.deps).startConversationTurn(input()),
      ).rejects.toBeInstanceOf(refusal);
      expectNothingWritten(fixture);
    }

    /** The receipt is let go, so the next resend decides afresh for its own conversation. */
    function expectNothingWritten(fixture: ReturnType<typeof reboundFixture>) {
      expect(fixture.abort).toHaveBeenCalled();
      expect(fixture.acceptTurn).not.toHaveBeenCalled();
      expect(fixture.mint).not.toHaveBeenCalled();
      expect(fixture.dispatch).not.toHaveBeenCalled();
    }

    /** @scenario "A resent message never lands in a conversation its turn did not decide for" */
    it.each([
      { from: "an existing team conversation", visibility: "team" as const },
      { from: "an existing private conversation", visibility: "private" as const },
    ])("refuses it when sent from $from into a new one", async ({ visibility }) => {
      const fixture = reboundFixture({
        from: { id: "conversation-1", isNew: false, visibility },
      });

      await expectRefused({ fixture, refusal: LangyIdempotencyMismatchError });

      // Refused before reading where it would land: nothing decided for it applies there.
      expect(fixture.ensureConversation).toHaveBeenCalledTimes(1);
      expect(fixture.ask).toHaveBeenCalledTimes(1);
    });

    /** @scenario "A resent message never lands in a conversation its turn did not decide for" */
    it.each([
      {
        earlier: "a conversation that exists",
        landing: { answer: { id: "conversation-earlier", isNew: false } },
        refusal: LangyIdempotencyMismatchError,
      },
      {
        earlier: "a conversation another person started",
        landing: { rejection: new LangyConversationNotOwnedError("conversation-earlier") },
        refusal: LangyIdempotencyMismatchError,
      },
      {
        earlier: "an archived conversation",
        landing: {
          rejection: new LangyConversationIdUnadoptableError("conversation-earlier", "archived"),
        },
        refusal: LangyIdempotencyMismatchError,
      },
      {
        earlier: "a team conversation the sender was removed from",
        landing: { rejection: new LangyConversationNotFoundError("conversation-earlier") },
        refusal: LangyConversationNotFoundError,
      },
    ])(
      "refuses it when sent from none and the earlier send was in $earlier",
      async ({ landing, refusal }) => {
        const fixture = reboundFixture({ landing });

        await expectRefused({ fixture, refusal });

        expect(fixture.ensureConversation).toHaveBeenLastCalledWith(
          expect.objectContaining({ conversationId: "conversation-earlier", adoptUnknownId: true }),
        );
        // Both reads ran on the turn's one team answer: membership was asked once.
        expect(fixture.ensureConversation).toHaveBeenCalledTimes(2);
        expect(fixture.ask).toHaveBeenCalledTimes(1);
      },
    );

    it("lets the receipt go and writes nothing when the read of the earlier conversation fails", async () => {
      const fixture = reboundFixture({ landing: { rejection: new Error("projection is down") } });

      await expect(
        LangyTurnService.create(fixture.deps).startConversationTurn(input()),
      ).rejects.toThrow("projection is down");

      expectNothingWritten(fixture);
    });

    /** @scenario "A resent message never lands in a conversation its turn did not decide for" */
    it("resumes a send from none whose earlier new conversation was never written", async () => {
      const fixture = reboundFixture();

      const started = await LangyTurnService.create(fixture.deps).startConversationTurn(input());

      expect(started.conversationId).toBe("conversation-earlier");
      expect(fixture.ensureConversation).toHaveBeenLastCalledWith(
        expect.objectContaining({ conversationId: "conversation-earlier", adoptUnknownId: true }),
      );
      expect(fixture.ask).toHaveBeenCalledTimes(1);
      expect(fixture.abort).not.toHaveBeenCalled();
      expect(fixture.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: "conversation-earlier" }),
      );
    });
  });

  describe("given a member's post that may queue", () => {
    const CONVERSATION = "conversation-1";
    const twinAdmission = (twin: MemoryLangyTurnAdmissionRepository) => ({
      claim: twin.claim.bind(twin),
      commit: twin.commit.bind(twin),
      confirmAccepted: twin.confirmAccepted.bind(twin),
      abort: twin.abort.bind(twin),
      release: twin.release.bind(twin),
      requeueRequest: twin.requeueRequest.bind(twin),
    });
    const post = (over: Partial<StartConversationTurnInput> = {}) =>
      input({ requestedConversationId: CONVERSATION, queueWhenBusy: true, ...over });
    const postedTurnId = (sent: StartConversationTurnInput) =>
      LangyTurnSharedService.create().langyTurnIdentity({
        userId: "user-1",
        idempotencyKey: sent.idempotencyKey,
        messages: sent.messages,
      }).turnId;

    function memberFixture(twin: MemoryLangyTurnAdmissionRepository) {
      const queueMemberMessage = vi.fn<LangyConversationService["queueMemberMessage"]>(
        async () => undefined,
      );
      const acceptTurn = vi.fn(async () => ({ turnId: "turn-1" }));
      const fixture = makeFixture({
        admission: twinAdmission(twin),
        conversations: {
          ensureConversation: vi.fn(async () => ({ id: CONVERSATION, isNew: false })),
          findByIdVisible: vi.fn(async () => conversationDetail({ status: "idle" })),
          findPendingHandoff: vi.fn(async () => null),
          findRunToken: vi.fn(async () => "run-token"),
          acceptTurn,
          finalizeTurn: vi.fn(async () => ({ messageId: "message-1" })),
          queueMemberMessage,
        },
      });
      return { service: LangyTurnService.create(fixture.deps), queueMemberMessage, acceptTurn };
    }

    /** Another person's turn holds the conversation. */
    const holdConversation = (twin: MemoryLangyTurnAdmissionRepository) =>
      twin.claim({
        projectId: "project-1",
        userId: "user-other",
        idempotencyKey: "other-send",
        conversationId: CONVERSATION,
        turnId: "turn-running",
      });

    describe("when another turn holds the conversation", () => {
      /** @scenario "A post while Langy is busy is queued" */
      it("queues it under its author and starts no turn", async () => {
        const twin = MemoryLangyTurnAdmissionRepository.create(LangyMemoryStore.create());
        await holdConversation(twin);
        const { service, queueMemberMessage, acceptTurn } = memberFixture(twin);
        const sent = post();

        await expect(service.startConversationTurn(sent)).resolves.toEqual({
          conversationId: CONVERSATION,
          turnId: postedTurnId(sent),
          queued: true,
        });
        expect(queueMemberMessage).toHaveBeenCalledWith(
          expect.objectContaining({ turnId: postedTurnId(sent), userId: "user-1" }),
        );
        expect(acceptTurn).not.toHaveBeenCalled();
      });

      /** @scenario "A queued post replayed while Langy is still busy stays queued once" */
      it("answers the same queued turn when the post is replayed", async () => {
        const twin = MemoryLangyTurnAdmissionRepository.create(LangyMemoryStore.create());
        await holdConversation(twin);
        const { service, queueMemberMessage } = memberFixture(twin);

        const first = await service.startConversationTurn(post());
        const again = await service.startConversationTurn(post());

        expect(again).toEqual(first);
        const queuedTurns = queueMemberMessage.mock.calls.map(([call]) => call.turnId);
        expect(new Set(queuedTurns)).toEqual(new Set([first.turnId]));
        await expect(
          twin.findQueuedRequests({
            projectId: "project-1",
            conversationId: CONVERSATION,
            turnId: first.turnId,
          }),
        ).resolves.toHaveLength(1);
      });
    });

    describe("when the post already started a turn", () => {
      /** @scenario "The same key and text replays the same turn" */
      it("answers the same turn and starts no second one", async () => {
        const twin = MemoryLangyTurnAdmissionRepository.create(LangyMemoryStore.create());
        const { service, acceptTurn } = memberFixture(twin);

        const first = await service.startConversationTurn(post());
        const again = await service.startConversationTurn(post());

        expect(again.turnId).toBe(first.turnId);
        expect(again.queued).toBeUndefined();
        expect(acceptTurn).toHaveBeenCalledOnce();
      });

      /** @scenario "The same key with other text is refused" */
      it("refuses other text under the same key", async () => {
        const twin = MemoryLangyTurnAdmissionRepository.create(LangyMemoryStore.create());
        const { service } = memberFixture(twin);
        await service.startConversationTurn(post());

        await expect(
          service.startConversationTurn(
            post({ messages: [{ role: "user", parts: [{ type: "text", text: "other" }] }] }),
          ),
        ).rejects.toMatchObject({ code: "langy_idempotency_mismatch" });
      });
    });

    describe("when an older post still waits and nothing runs", () => {
      /** @scenario "A post while older posts wait is queued behind them" */
      it("queues the newer post, and the older one starts first", async () => {
        const twin = MemoryLangyTurnAdmissionRepository.create(LangyMemoryStore.create());
        await holdConversation(twin);
        const { service } = memberFixture(twin);
        const older = await service.startConversationTurn(
          post({ idempotencyKey: "00000000-0000-4000-8000-0000000000a1" }),
        );
        await twin.release({ projectId: "project-1", conversationId: CONVERSATION });

        const newer = await service.startConversationTurn(
          post({ idempotencyKey: "00000000-0000-4000-8000-0000000000a2" }),
        );
        const oldest = await service.startConversationTurn(
          post({ idempotencyKey: "00000000-0000-4000-8000-0000000000a1", isOldestQueued: true }),
        );

        expect(newer.queued).toBe(true);
        expect(oldest).toMatchObject({ conversationId: CONVERSATION, turnId: older.turnId });
        expect(oldest.queued).toBeUndefined();
      });
    });

    describe("when the fold still reads another turn running after the claim", () => {
      it("puts the post back as queued instead of refusing it", async () => {
        const twin = MemoryLangyTurnAdmissionRepository.create(LangyMemoryStore.create());
        const fixture = memberFixture(twin);
        const findByIdVisible = vi.fn(async () =>
          conversationDetail({ status: "running", currentTurnId: "turn-other" }),
        );
        const { deps } = makeFixture({
          admission: twinAdmission(twin),
          conversations: {
            ensureConversation: vi.fn(async () => ({ id: CONVERSATION, isNew: false })),
            findByIdVisible,
            findPendingHandoff: vi.fn(async () => null),
            findRunToken: vi.fn(async () => "run-token"),
            acceptTurn: vi.fn(async () => ({ turnId: "turn-1" })),
            queueMemberMessage: fixture.queueMemberMessage,
          },
        });
        const sent = post();

        await expect(LangyTurnService.create(deps).startConversationTurn(sent)).resolves.toEqual({
          conversationId: CONVERSATION,
          turnId: postedTurnId(sent),
          queued: true,
        });
        await expect(
          twin.findQueuedRequests({
            projectId: "project-1",
            conversationId: CONVERSATION,
            turnId: postedTurnId(sent),
          }),
        ).resolves.toEqual([{ userId: "user-1", idempotencyKey: sent.idempotencyKey }]);
      });
    });
  });

  describe("given an unattended run continuing its schedule's conversation", () => {
    /** @scenario "A continued run keeps its conversation's title and origin" */
    it("records no conversation start, so the first title and origin stay", async () => {
      const fixture = makeFixture();

      await LangyTurnService.create(fixture.deps).startConversationTurn(
        input({
          requestedConversationId: "conversation-1",
          unattended: { title: "Daily insights - Other", countTurn: async () => {} },
        }),
      );

      expect(fixture.acceptTurn).toHaveBeenCalledOnce();
      expect(fixture.acceptTurn).toHaveBeenCalledWith(
        expect.not.objectContaining({ conversationStart: expect.anything() }),
      );
    });
  });
});
