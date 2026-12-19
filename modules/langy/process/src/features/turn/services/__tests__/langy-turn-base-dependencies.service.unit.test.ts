/**
 * LangyTurnBaseDependenciesService resolves the harness once per turn and threads it into
 * credentials — from there it rides along on the worker probe, the handoff stash, and the dispatch
 * payload, unset when no harness resolver is composed.
 */
import { LANGY_TEAM_ACTOR_USER_ID } from "@langwatch/langy-contract";
import { AggregateProjectIsReadOnlyError } from "@langwatch/project-contract";
import { describe, expect, it, vi } from "vitest";

import {
  langyTurnDeps,
  type LangyTurnDepsOverrides,
  workerCredentials,
  conversationDetail,
  projectsOfKind,
} from "../../../../__tests__/support/langy-turn-deps.ts";
import type { LangyWorkerProbeInput } from "../../../../channels/langy-worker.channel.ts";
import { LangyTeamReadGateService } from "../../../../services/langy-team-read-gate.service.ts";
import { LangyTurnBaseDependenciesService } from "../langy-turn-base-dependencies.service.ts";
import { LangyTurnService, type StartConversationTurnInput } from "../langy-turn.service.ts";

function makeFixture(over: LangyTurnDepsOverrides = {}) {
  const probe = vi.fn<(input: LangyWorkerProbeInput) => Promise<boolean>>(async () => false);
  const dispatch = vi.fn(async () => "accepted" as const);
  const stash = vi.fn(async () => undefined);

  const deps = langyTurnDeps({
    conversations: {
      ensureConversation: vi.fn(async () => ({ id: "conversation-1", isNew: false })),
      findByIdVisible: vi.fn(async () => conversationDetail({ status: "idle" })),
      findPendingHandoff: vi.fn(async () => null),
      findRunToken: vi.fn(async () => "run-token"),
      acceptTurn: vi.fn(async () => ({ turnId: "turn-1" })),
      finalizeTurn: vi.fn(async () => ({ messageId: "message-1" })),
    },
    credentials: {
      getOrProvision: vi.fn(async () => workerCredentials({ organizationId: "organization-1" })),
      findEgressAllowlist: vi.fn(async () => null),
      resolveMirrorTier: vi.fn(async () => "content" as const),
      findModelsAllowed: vi.fn(async () => null),
      mintTeamTurnKey: vi.fn(async () => ({ token: "team-key" })),
    },
    models: { resolve: vi.fn(async () => ({ modelId: "openai/gpt-5-mini" })) },
    worker: {
      probe,
      dispatch,
      cancel: vi.fn(async () => undefined),
      warm: vi.fn(async () => undefined),
    },
    permits: {
      check: vi.fn(async () => ({ allowed: true, resetAt: 0 })),
    },
    perDayPrCap: 5,
    sessionKeys: {
      mint: vi.fn(async () => ({ token: "session-key", apiKeyId: "key-1" })),
      revoke: vi.fn(async () => undefined),
    },
    context: { render: vi.fn(() => null) },
    uiActionSurface: { resolve: vi.fn(async () => true) },
    skillGates: { resolveDisabled: vi.fn(async () => []) },
    metrics: { count: vi.fn() },
    admission: {
      claim: vi.fn(async () => ({
        kind: "claimed" as const,
        claimToken: "claim-1",
        conversationId: "conversation-1",
        turnId: "turn-1",
      })),
      commit: vi.fn(async () => undefined),
      abort: vi.fn(async () => undefined),
      release: vi.fn(async () => undefined),
    },
    accessStore: {
      grant: vi.fn(async () => undefined),
      isTurnActor: vi.fn(async () => true),
    },
    handoffStore: { stash },
    messages: { findAllByConversation: vi.fn(async () => []) },
    ...over,
  });

  return { deps, probe, dispatch, stash };
}

const input: StartConversationTurnInput = {
  projectId: "project-1",
  idempotencyKey: "00000000-0000-4000-8000-000000000001",
  session: { user: { id: "user-1" } },
  requestedConversationId: null,
  messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
  isRetry: false,
  turnContext: {},
};

describe("LangyTurnBaseDependenciesService harness resolution", () => {
  describe("when the harness flag resolves for the turn", () => {
    it("rides the harness on the probe, the handoff stash and the dispatch", async () => {
      const fixture = makeFixture({
        harness: { resolve: vi.fn(async () => "pi" as const) },
      });

      await LangyTurnService.create(fixture.deps).startConversationTurn(input);

      expect(fixture.probe).toHaveBeenCalledWith(expect.objectContaining({ harness: "pi" }));
      expect(fixture.stash).toHaveBeenCalledWith(
        expect.objectContaining({
          credentials: expect.objectContaining({ harness: "pi" }),
        }),
      );
      expect(fixture.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          credentials: expect.objectContaining({ harness: "pi" }),
        }),
      );
    });

    it("leaves the harness unset when no resolver is composed", async () => {
      const fixture = makeFixture();

      await LangyTurnService.create(fixture.deps).startConversationTurn(input);

      const probeArgs = fixture.probe.mock.calls[0]![0];
      expect(probeArgs.harness).toBeUndefined();
    });
  });
});

describe("LangyTurnBaseDependenciesService on an aggregate project", () => {
  /** @scenario Langy refuses to start on an aggregate with the read-only refusal */
  it("refuses as read only before writing a conversation, resolving a model or a key", async () => {
    const ensureConversation = vi.fn();
    const resolve = vi.fn();
    const getOrProvision = vi.fn();
    const claim = vi.fn();
    const mint = vi.fn();
    const fixture = makeFixture({
      projects: projectsOfKind("aggregate"),
      conversations: { ensureConversation },
      models: { resolve },
      credentials: { getOrProvision },
      admission: { claim },
      sessionKeys: { mint },
    });

    const refusal = await LangyTurnService.create(fixture.deps)
      .startConversationTurn(input)
      .then(() => null)
      .catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(AggregateProjectIsReadOnlyError);
    expect(refusal).toMatchObject({ code: "aggregate_project_is_read_only", httpStatus: 403 });
    expect(ensureConversation).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    expect(getOrProvision).not.toHaveBeenCalled();
    expect(claim).not.toHaveBeenCalled();
    expect(mint).not.toHaveBeenCalled();
  });
});

/**
 * The real team gate over a fake membership answer, recording what it is asked. Handed to the
 * turn as a plain `ask` member: the deps fixture copies own members, not a class's methods.
 */
function teamGateOf({ released = true, isMember = true } = {}) {
  const releaseAsks: unknown[] = [];
  const memberAsks: unknown[] = [];
  const real = LangyTeamReadGateService.create({
    projects: { getOrganizationId: async () => "organization-1" },
    team: {
      isTeamReleasedFor: async (asked) => {
        releaseAsks.push(asked);
        return released;
      },
      isTeamMember: async (asked) => {
        memberAsks.push(asked);
        return isMember;
      },
    },
  });
  const gate = { ask: (asked: Parameters<typeof real.ask>[0]) => real.ask(asked) };
  return { gate, releaseAsks, memberAsks };
}

describe("LangyTurnBaseDependenciesService recording a new conversation's scope", () => {
  function newConversationFixture(over: LangyTurnDepsOverrides = {}) {
    const acceptTurn = vi.fn<
      (input: { conversationStart?: Record<string, unknown> }) => Promise<{ turnId: string }>
    >(async () => ({ turnId: "turn-1" }));
    const fixture = makeFixture({
      conversations: {
        ensureConversation: vi.fn(async () => ({ id: "conversation-1", isNew: true })),
        findByIdVisible: vi.fn(async () => null),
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
        // A turn that records a team conversation runs on the team key (ADR-232 decision 8).
        mintTeamTurnKey: vi.fn(async () => ({ token: "team-key" })),
      },
      ...over,
    });

    return { ...fixture, acceptTurn };
  }

  const conversationStartOf = (
    acceptTurn: ReturnType<typeof newConversationFixture>["acceptTurn"],
  ) => acceptTurn.mock.calls[0]![0].conversationStart;

  describe("when team Langy is released and a team member asks for a team conversation", () => {
    /** @scenario "A team member's new team conversation is recorded as team" */
    it("starts the conversation as a team conversation of the LLM Ops project", async () => {
      const team = teamGateOf();
      const fixture = newConversationFixture({ teamGate: team.gate });

      await LangyTurnService.create(fixture.deps).startConversationTurn({
        ...input,
        visibility: "team",
      });

      expect(conversationStartOf(fixture.acceptTurn)).toMatchObject({
        scopeType: "llm_ops_project",
        visibility: "team",
      });
      expect(team.releaseAsks).toEqual([
        { userId: "user-1", projectId: "project-1", organizationId: "organization-1" },
      ]);
      expect(team.memberAsks).toEqual([{ userId: "user-1", projectId: "project-1" }]);
    });
  });

  describe("when a panel-open warm left a worker running on the person's own key", () => {
    /**
     * @scenario "A team turn runs on a key held to its project"
     * The warm worker answers the probe, so only the team role keeps the turn off it.
     */
    it("runs the first team turn on the team key, never the warm worker's", async () => {
      const mint = vi.fn(async () => ({ token: "session-key", apiKeyId: "key-1" }));
      const mintTeamTurnKey = vi.fn(async () => ({ token: "team-key" }));
      const fixture = newConversationFixture({
        teamGate: teamGateOf().gate,
        credentials: {
          getOrProvision: vi.fn(async () =>
            workerCredentials({ organizationId: "organization-1" }),
          ),
          findEgressAllowlist: vi.fn(async () => null),
          resolveMirrorTier: vi.fn(async () => "content" as const),
          findModelsAllowed: vi.fn(async () => null),
          mintTeamTurnKey,
        },
        sessionKeys: { mint, revoke: vi.fn(async () => undefined) },
      });
      fixture.probe.mockResolvedValue(true);

      await LangyTurnService.create(fixture.deps).startConversationTurn({
        ...input,
        visibility: "team",
      });

      expect(mintTeamTurnKey).toHaveBeenCalledWith({
        projectId: "project-1",
        userId: "user-1",
        team: "member",
      });
      expect(mint).not.toHaveBeenCalled();
      expect(fixture.probe).not.toHaveBeenCalled();
      // The team role rides the dispatch, so the pool cannot reuse a person-key worker.
      expect(fixture.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          credentials: expect.objectContaining({
            langwatchApiKey: "team-key",
            langwatchKeyRole: "team",
          }),
        }),
      );
    });

    it("still borrows the warm worker for a private conversation", async () => {
      const mintTeamTurnKey = vi.fn(async () => ({ token: "team-key" }));
      const fixture = newConversationFixture({
        teamGate: teamGateOf().gate,
        credentials: {
          getOrProvision: vi.fn(async () =>
            workerCredentials({ organizationId: "organization-1" }),
          ),
          findEgressAllowlist: vi.fn(async () => null),
          resolveMirrorTier: vi.fn(async () => "content" as const),
          findModelsAllowed: vi.fn(async () => null),
          mintTeamTurnKey,
        },
      });
      fixture.probe.mockResolvedValue(true);

      await LangyTurnService.create(fixture.deps).startConversationTurn({
        ...input,
        visibility: "private",
      });

      expect(mintTeamTurnKey).not.toHaveBeenCalled();
      expect(fixture.probe).toHaveBeenCalledWith(
        expect.objectContaining({ langwatchKeyRole: "person" }),
      );
    });
  });

  describe("when the person asking for a team conversation is not on the team", () => {
    /** @scenario "A person who is not on the team asking for a team conversation gets a private one" */
    it("starts the conversation as private", async () => {
      const fixture = newConversationFixture({ teamGate: teamGateOf({ isMember: false }).gate });

      await LangyTurnService.create(fixture.deps).startConversationTurn({
        ...input,
        visibility: "team",
      });

      expect(conversationStartOf(fixture.acceptTurn)).toMatchObject({
        scopeType: "llm_ops_project",
        visibility: "private",
      });
    });
  });

  describe("when the person asks for a team conversation in their personal project", () => {
    /** @scenario "A personal project's conversation is private even when team is asked for" */
    it("starts the conversation as private, scoped to the personal project", async () => {
      const fixture = newConversationFixture({
        projects: projectsOfKind("application", { isPersonal: true }),
        // A personal project has no team, so membership answers false there.
        teamGate: teamGateOf({ isMember: false }).gate,
      });

      await LangyTurnService.create(fixture.deps).startConversationTurn({
        ...input,
        visibility: "team",
      });

      expect(conversationStartOf(fixture.acceptTurn)).toMatchObject({
        scopeType: "personal_project",
        visibility: "private",
      });
    });
  });

  describe("when team Langy is not released for the organisation", () => {
    /** @scenario "While team Langy is off, a new conversation is private and records nothing new" */
    it("starts the conversation exactly as before, with no scope and no visibility", async () => {
      const team = teamGateOf({ released: false });
      const fixture = newConversationFixture({ teamGate: team.gate });

      await LangyTurnService.create(fixture.deps).startConversationTurn({
        ...input,
        visibility: "team",
      });

      const conversationStart = conversationStartOf(fixture.acceptTurn);
      expect(conversationStart).toBeDefined();
      expect(conversationStart).not.toHaveProperty("scopeType");
      expect(conversationStart).not.toHaveProperty("visibility");
      expect(team.memberAsks).toEqual([]);
    });
  });

  describe("when no team gate is composed", () => {
    it("starts the conversation exactly as before", async () => {
      const fixture = newConversationFixture();

      await LangyTurnService.create(fixture.deps).startConversationTurn({
        ...input,
        visibility: "team",
      });

      expect(conversationStartOf(fixture.acceptTurn)).not.toHaveProperty("visibility");
    });
  });

  describe("when an authz outage fails the team gate", () => {
    const outage = () => Promise.reject(new Error("authz is down"));

    /** @scenario "An authz outage still starts a new private conversation" */
    it.each([{ requested: undefined }, { requested: "team" as const }])(
      "starts a new conversation as private when $requested is asked for",
      async ({ requested }) => {
        const fixture = newConversationFixture({ teamGate: { ask: vi.fn(outage) } });

        await LangyTurnService.create(fixture.deps).startConversationTurn({
          ...input,
          ...(requested ? { visibility: requested } : {}),
        });

        // Recorded as while team Langy is off: the conversation folds to private.
        const conversationStart = conversationStartOf(fixture.acceptTurn);
        expect(conversationStart).toBeDefined();
        expect(conversationStart).not.toHaveProperty("visibility");
        expect(fixture.dispatch).toHaveBeenCalledWith(
          expect.objectContaining({
            credentials: expect.objectContaining({ langwatchKeyRole: "person" }),
          }),
        );
      },
    );
  });

  describe("when the turn continues a private conversation that already exists", () => {
    it("asks nothing about team Langy, however its reads use the answer", async () => {
      const ask = vi.fn(async () => "member" as const);
      const fixture = makeFixture({
        teamGate: { ask },
        conversations: {
          ensureConversation: vi.fn(async () => ({
            id: "conversation-1",
            isNew: false,
            visibility: "private" as const,
          })),
          // Each read consults the answer it was handed, as a read that misses its row would.
          findByIdVisible: vi.fn(async ({ team }: { team?: () => Promise<string> }) => {
            await team?.();
            return conversationDetail({ status: "idle" });
          }),
          findPendingHandoff: vi.fn(async () => null),
          findRunToken: vi.fn(async () => "run-token"),
          acceptTurn: vi.fn(async () => ({ turnId: "turn-1" })),
          finalizeTurn: vi.fn(async () => ({ messageId: "message-1" })),
        },
      });

      await LangyTurnService.create(fixture.deps).startConversationTurn({
        ...input,
        visibility: "team",
      });

      expect(ask).not.toHaveBeenCalled();
    });
  });

  describe("when a team conversation is asked for in an aggregate project", () => {
    /** @scenario "An aggregate project has no team Langy" */
    it("refuses it as read-only before writing a conversation", async () => {
      const ensureConversation = vi.fn();
      const fixture = newConversationFixture({
        projects: projectsOfKind("aggregate"),
        conversations: { ensureConversation },
      });

      const refusal = await LangyTurnService.create(fixture.deps)
        .startConversationTurn({ ...input, visibility: "team" })
        .then(() => null)
        .catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(AggregateProjectIsReadOnlyError);
      expect(ensureConversation).not.toHaveBeenCalled();
    });
  });
});

/**
 * Spec: specs/langy/team-conversation.feature (ADR-232 decision 6). The release and membership are
 * asked once per turn, and every check of that turn reads the one answer.
 */
describe("LangyTurnBaseDependenciesService continuing a team conversation", () => {
  type TeamCheck = { team?: () => Promise<string> };

  function teamTurnFixture({
    readable = true,
    gateFails = false,
    afterClaim,
  }: {
    readable?: boolean;
    gateFails?: boolean;
    /** What the conversation reads as once the turn holds its claim. */
    afterClaim?: "gone" | "unreadable";
  } = {}) {
    const ask = vi.fn(async () => {
      if (gateFails) throw new Error("authz is down");
      return "member" as const;
    });
    const acceptTurn = vi.fn(async () => ({ turnId: "turn-1" }));
    const claim = vi.fn(async () => ({
      kind: "claimed" as const,
      claimToken: "claim-1",
      conversationId: "conversation-1",
      turnId: "turn-1",
    }));
    const mint = vi.fn(async () => ({ token: "session-key", apiKeyId: "key-1" }));
    const mintTeamTurnKey = vi.fn(async () => ({ token: "team-key" }));
    // Each check reads the answer it was handed, as the real reads do.
    const ensureConversation = vi.fn(async ({ team }: TeamCheck) => {
      await team?.();
      return { id: "conversation-1", isNew: false, visibility: "team" as const };
    });
    const findByIdVisible = vi.fn(async ({ team }: TeamCheck) => {
      await team?.();
      const claimed = claim.mock.calls.length > 0;
      if (claimed && afterClaim === "unreadable") throw new Error("projection is down");
      if (claimed && afterClaim === "gone") return null;
      return readable ? conversationDetail({ status: "idle", visibility: "team" }) : null;
    });
    const abort = vi.fn(async () => undefined);
    const fixture = makeFixture({
      teamGate: { ask },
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
        mintTeamTurnKey,
      },
      sessionKeys: { mint, revoke: vi.fn(async () => undefined) },
      admission: {
        claim,
        commit: vi.fn(async () => undefined),
        abort,
        release: vi.fn(async () => undefined),
      },
    });

    return {
      ...fixture,
      ask,
      acceptTurn,
      claim,
      abort,
      mint,
      mintTeamTurnKey,
      ensureConversation,
      findByIdVisible,
    };
  }

  describe("when a team member sends a message", () => {
    /** @scenario "A turn asks team membership once" */
    it("asks the team gate once and hands that one answer to every check and the key", async () => {
      const fixture = teamTurnFixture();

      await LangyTurnService.create(fixture.deps).startConversationTurn({
        ...input,
        requestedConversationId: "conversation-1",
      });

      expect(fixture.ask).toHaveBeenCalledTimes(1);
      const handed = [
        ...fixture.ensureConversation.mock.calls.map(([call]) => call.team),
        ...fixture.findByIdVisible.mock.calls.map(([call]) => call.team),
      ];
      expect(fixture.findByIdVisible.mock.calls.length).toBeGreaterThan(1);
      expect(new Set(handed).size).toBe(1);
      expect(fixture.mintTeamTurnKey).toHaveBeenCalledWith({
        projectId: "project-1",
        userId: "user-1",
        team: "member",
      });
    });
  });

  describe("when the team conversation can no longer be read once the turn has it", () => {
    /** @scenario "A team turn whose conversation can no longer be read is refused" */
    it("refuses as not found, and nothing lands in it, not even as a private turn", async () => {
      const fixture = teamTurnFixture({ readable: false });

      await expect(
        LangyTurnService.create(fixture.deps).startConversationTurn({
          ...input,
          requestedConversationId: "conversation-1",
        }),
      ).rejects.toMatchObject({ code: "langy_conversation_not_found" });

      expect(fixture.claim).not.toHaveBeenCalled();
      expect(fixture.acceptTurn).not.toHaveBeenCalled();
      expect(fixture.mint).not.toHaveBeenCalled();
      expect(fixture.mintTeamTurnKey).not.toHaveBeenCalled();
      expect(fixture.dispatch).not.toHaveBeenCalled();
    });
  });

  describe("when an authz outage fails the team gate", () => {
    /** @scenario "An authz outage refuses a turn in an existing team conversation" */
    it("refuses the turn, and nothing lands in the team conversation", async () => {
      const fixture = teamTurnFixture({ gateFails: true });

      await expect(
        LangyTurnService.create(fixture.deps).startConversationTurn({
          ...input,
          requestedConversationId: "conversation-1",
        }),
      ).rejects.toThrow("authz is down");

      expect(fixture.claim).not.toHaveBeenCalled();
      expect(fixture.acceptTurn).not.toHaveBeenCalled();
      expect(fixture.mint).not.toHaveBeenCalled();
      expect(fixture.mintTeamTurnKey).not.toHaveBeenCalled();
      expect(fixture.dispatch).not.toHaveBeenCalled();
    });
  });

  describe("when the team conversation reads as gone once the turn holds its claim", () => {
    /** @scenario "A team turn whose conversation can no longer be read is refused" */
    it.each([
      { afterClaim: "gone" as const, refusal: { code: "langy_conversation_not_found" } },
      { afterClaim: "unreadable" as const, refusal: { message: "projection is down" } },
    ])("refuses when it is $afterClaim, minting and dispatching nothing", async (row) => {
      const fixture = teamTurnFixture({ afterClaim: row.afterClaim });

      await expect(
        LangyTurnService.create(fixture.deps).startConversationTurn({
          ...input,
          requestedConversationId: "conversation-1",
        }),
      ).rejects.toMatchObject(row.refusal);

      expect(fixture.claim).toHaveBeenCalled();
      expect(fixture.abort).toHaveBeenCalled();
      expect(fixture.acceptTurn).not.toHaveBeenCalled();
      expect(fixture.mint).not.toHaveBeenCalled();
      expect(fixture.mintTeamTurnKey).not.toHaveBeenCalled();
      expect(fixture.dispatch).not.toHaveBeenCalled();
    });
  });

  describe("given a member's turn in a conversation marked as a run", () => {
    const resolveIn = (visibility: "team" | "private") => {
      const { deps } = makeFixture({
        teamGate: { ask: vi.fn(async () => "member" as const) },
        conversations: {
          ensureConversation: vi.fn(async () => ({
            id: "conversation-1",
            isNew: false,
            visibility,
          })),
          findByIdVisible: vi.fn(async () => conversationDetail({ origin: "run", visibility })),
        },
      });
      return LangyTurnBaseDependenciesService.create().resolve({
        deps,
        projectId: "project-1",
        userId: "user-1",
        session: { user: { id: "user-1" } },
        requestedConversationId: "conversation-1",
      });
    };

    /** @scenario "A member's turn in a team run conversation runs as a team turn" */
    it("runs a turn in a team run conversation as a team turn, off the unattended ceiling", async () => {
      await expect(resolveIn("team")).resolves.toMatchObject({ readOnly: false, keyRole: "team" });
    });

    /** @scenario "A turn in a private run conversation stays read-only" */
    it("keeps a turn in a private run conversation read-only", async () => {
      await expect(resolveIn("private")).resolves.toMatchObject({
        readOnly: true,
        keyRole: "read_only",
      });
    });
  });
});

describe("LangyTurnBaseDependenciesService for a team turn no person started", () => {
  function teamActorFixture(over: LangyTurnDepsOverrides = {}) {
    const acceptTurn = vi.fn<
      (input: {
        conversationStart?: Record<string, unknown>;
        userMessage?: Record<string, unknown>;
        teamRun?: Record<string, unknown>;
      }) => Promise<{ turnId: string }>
    >(async () => ({ turnId: "turn-1" }));
    const mintTeamTurnKey = vi.fn(async () => ({ token: "team-key" }));
    const mint = vi.fn(async () => ({ token: "session-key", apiKeyId: "key-1" }));
    const claim = vi.fn(async () => ({
      kind: "claimed" as const,
      claimToken: "claim-1",
      conversationId: "conversation-1",
      turnId: "turn-1",
    }));
    const team = teamGateOf();
    const fixture = makeFixture({
      teamGate: team.gate,
      conversations: {
        ensureConversation: vi.fn(async () => ({ id: "conversation-1", isNew: true })),
        findByIdVisible: vi.fn(async () => null),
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
        mintTeamTurnKey,
      },
      sessionKeys: { mint, revoke: vi.fn(async () => undefined) },
      admission: {
        claim,
        commit: vi.fn(async () => undefined),
        abort: vi.fn(async () => undefined),
        release: vi.fn(async () => undefined),
      },
      ...over,
    });
    const teamTurn: StartConversationTurnInput = {
      ...input,
      idempotencyKey: "insight-daily-run:schedule-1:run-1",
      session: { user: { id: LANGY_TEAM_ACTOR_USER_ID, name: null, email: null } },
      visibility: "team",
      unattended: {
        countTurn: async () => {},
        teamActor: {
          team: async () => "member",
          costAttribution: { kind: "evaluation", monitorId: "monitor-1" },
        },
      },
    };
    return { ...fixture, acceptTurn, mintTeamTurnKey, mint, claim, team, teamTurn };
  }

  /** @scenario "A project schedule's turn runs on the scope's team key" */
  it("runs on the team key minted on the caller's answer, asking no person anything", async () => {
    const fixture = teamActorFixture();

    await LangyTurnService.create(fixture.deps).startConversationTurn(fixture.teamTurn);

    expect(fixture.mintTeamTurnKey).toHaveBeenCalledWith({
      projectId: "project-1",
      userId: LANGY_TEAM_ACTOR_USER_ID,
      team: "member",
    });
    expect(fixture.mint).not.toHaveBeenCalled();
    expect(fixture.team.releaseAsks).toEqual([]);
    expect(fixture.team.memberAsks).toEqual([]);
    expect(fixture.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        credentials: expect.objectContaining({
          langwatchApiKey: "team-key",
          langwatchKeyRole: "team",
        }),
      }),
    );
  });

  /** @scenario "A team turn's conversation and message are recorded as the team" */
  it("records the new run conversation and its message under the team", async () => {
    const fixture = teamActorFixture();

    await LangyTurnService.create(fixture.deps).startConversationTurn(fixture.teamTurn);

    const accepted = fixture.acceptTurn.mock.calls[0]![0];
    expect(accepted.conversationStart).toMatchObject({
      userId: LANGY_TEAM_ACTOR_USER_ID,
      origin: "run",
      visibility: "team",
    });
    expect(accepted.userMessage).toMatchObject({ userId: LANGY_TEAM_ACTOR_USER_ID });
  });

  /** @scenario "A team turn records its caller's key and cost cap on its accepted event" */
  it("records the caller's idempotency key and the evaluation it counts against", async () => {
    const fixture = teamActorFixture();

    await LangyTurnService.create(fixture.deps).startConversationTurn(fixture.teamTurn);

    expect(fixture.acceptTurn.mock.calls[0]![0].teamRun).toEqual({
      idempotencyKey: "insight-daily-run:schedule-1:run-1",
      costAttribution: { kind: "evaluation", monitorId: "monitor-1" },
    });
  });

  /** @scenario "A team turn records its source on its accepted event" */
  it("records the source the caller started the turn with", async () => {
    const fixture = teamActorFixture();
    const source = { kind: "insight_schedule", ref: { scheduleId: "schedule-1" } };
    const unattended = fixture.teamTurn.unattended!;

    await LangyTurnService.create(fixture.deps).startConversationTurn({
      ...fixture.teamTurn,
      unattended: { ...unattended, teamActor: { ...unattended.teamActor!, source } },
    });

    expect(fixture.acceptTurn.mock.calls[0]![0].teamRun).toMatchObject({
      idempotencyKey: "insight-daily-run:schedule-1:run-1",
      source,
    });
  });

  /** @scenario "A team turn is refused where its conversation would be private" */
  it("refuses in a personal project before a key is minted or the turn claimed", async () => {
    const fixture = teamActorFixture({
      projects: projectsOfKind("application", { isPersonal: true }),
    });

    await expect(
      LangyTurnService.create(fixture.deps).startConversationTurn(fixture.teamTurn),
    ).rejects.toMatchObject({ code: "langy_unattended_team_unavailable" });
    expect(fixture.mintTeamTurnKey).not.toHaveBeenCalled();
    expect(fixture.claim).not.toHaveBeenCalled();
  });
});
