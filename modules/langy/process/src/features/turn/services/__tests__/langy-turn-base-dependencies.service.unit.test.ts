/**
 * LangyTurnBaseDependenciesService resolves the harness once per turn and threads it into
 * credentials — from there it rides along on the worker probe, the handoff stash, and the dispatch
 * payload, unset when no harness resolver is composed.
 */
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
      mintTeamKey: vi.fn(async () => ({ token: "team-key" })),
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

describe("LangyTurnBaseDependenciesService recording a new conversation's scope", () => {
  function newConversationFixture(over: LangyTurnDepsOverrides = {}) {
    const acceptTurn = vi.fn<
      (input: { conversationStart?: Record<string, unknown> }) => Promise<{ turnId: string }>
    >(async () => ({ turnId: "turn-1" }));
    const isTeamReleased = vi.fn(async () => true);
    const isTeamMember = vi.fn(async () => true);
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
      teamRelease: { isTeamReleased },
      teamMembers: { isTeamMember },
      ...over,
    });

    return { ...fixture, acceptTurn, isTeamReleased, isTeamMember };
  }

  const conversationStartOf = (
    acceptTurn: ReturnType<typeof newConversationFixture>["acceptTurn"],
  ) => acceptTurn.mock.calls[0]![0].conversationStart;

  describe("when team Langy is released and a team member asks for a team conversation", () => {
    /** @scenario "A team member's new team conversation is recorded as team" */
    it("starts the conversation as a team conversation of the LLM Ops project", async () => {
      const fixture = newConversationFixture();

      await LangyTurnService.create(fixture.deps).startConversationTurn({
        ...input,
        visibility: "team",
      });

      expect(conversationStartOf(fixture.acceptTurn)).toMatchObject({
        scopeType: "llm_ops_project",
        visibility: "team",
      });
      expect(fixture.isTeamReleased).toHaveBeenCalledWith({
        user: { id: "user-1" },
        projectId: "project-1",
        organizationId: "organization-1",
      });
      expect(fixture.isTeamMember).toHaveBeenCalledWith({
        userId: "user-1",
        projectId: "project-1",
      });
    });
  });

  describe("when a panel-open warm left a worker running on the person's own key", () => {
    /** @scenario "A team turn runs on a key held to its project" */
    it("runs the first team turn on the team key, never the warm worker's", async () => {
      const mint = vi.fn(async () => ({ token: "session-key", apiKeyId: "key-1" }));
      const mintTeamKey = vi.fn(async () => ({ token: "team-key" }));
      const fixture = newConversationFixture({
        credentials: {
          getOrProvision: vi.fn(async () =>
            workerCredentials({ organizationId: "organization-1" }),
          ),
          findEgressAllowlist: vi.fn(async () => null),
          resolveMirrorTier: vi.fn(async () => "content" as const),
          findModelsAllowed: vi.fn(async () => null),
          mintTeamKey,
        },
        sessionKeys: { mint, revoke: vi.fn(async () => undefined) },
      });
      fixture.probe.mockResolvedValue(true);

      await LangyTurnService.create(fixture.deps).startConversationTurn({
        ...input,
        visibility: "team",
      });

      expect(mintTeamKey).toHaveBeenCalledWith({ projectId: "project-1", userId: "user-1" });
      expect(mint).not.toHaveBeenCalled();
      expect(fixture.probe).not.toHaveBeenCalled();
      expect(fixture.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          credentials: expect.objectContaining({ langwatchApiKey: "team-key" }),
        }),
      );
    });

    it("still borrows the warm worker for a private conversation", async () => {
      const mintTeamKey = vi.fn(async () => ({ token: "team-key" }));
      const fixture = newConversationFixture({
        credentials: {
          getOrProvision: vi.fn(async () =>
            workerCredentials({ organizationId: "organization-1" }),
          ),
          findEgressAllowlist: vi.fn(async () => null),
          resolveMirrorTier: vi.fn(async () => "content" as const),
          findModelsAllowed: vi.fn(async () => null),
          mintTeamKey,
        },
      });
      fixture.probe.mockResolvedValue(true);

      await LangyTurnService.create(fixture.deps).startConversationTurn({
        ...input,
        visibility: "private",
      });

      expect(mintTeamKey).not.toHaveBeenCalled();
      expect(fixture.probe).toHaveBeenCalled();
    });
  });

  describe("when a team member continues a conversation recorded as team", () => {
    it("runs the turn on the team key", async () => {
      const mintTeamKey = vi.fn(async () => ({ token: "team-key" }));
      const fixture = makeFixture({
        conversations: {
          ensureConversation: vi.fn(async () => ({ id: "conversation-1", isNew: false })),
          findByIdVisible: vi.fn(async () =>
            conversationDetail({ status: "idle", visibility: "team" }),
          ),
          findPendingHandoff: vi.fn(async () => null),
          findRunToken: vi.fn(async () => "run-token"),
          acceptTurn: vi.fn(async () => ({ turnId: "turn-1" })),
          finalizeTurn: vi.fn(async () => ({ messageId: "message-1" })),
        },
        credentials: {
          getOrProvision: vi.fn(async () =>
            workerCredentials({ organizationId: "organization-1" }),
          ),
          findEgressAllowlist: vi.fn(async () => null),
          resolveMirrorTier: vi.fn(async () => "content" as const),
          findModelsAllowed: vi.fn(async () => null),
          mintTeamKey,
        },
      });

      await LangyTurnService.create(fixture.deps).startConversationTurn(input);

      expect(mintTeamKey).toHaveBeenCalledOnce();
      expect(fixture.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          credentials: expect.objectContaining({ langwatchApiKey: "team-key" }),
        }),
      );
    });
  });

  describe("when the person asking for a team conversation is not on the team", () => {
    /** @scenario "A person who is not on the team asking for a team conversation gets a private one" */
    it("starts the conversation as private", async () => {
      const fixture = newConversationFixture({
        teamMembers: { isTeamMember: vi.fn(async () => false) },
      });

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
      const isTeamMember = vi.fn(async () => true);
      const fixture = newConversationFixture({
        teamRelease: { isTeamReleased: vi.fn(async () => false) },
        teamMembers: { isTeamMember },
      });

      await LangyTurnService.create(fixture.deps).startConversationTurn({
        ...input,
        visibility: "team",
      });

      const conversationStart = conversationStartOf(fixture.acceptTurn);
      expect(conversationStart).toBeDefined();
      expect(conversationStart).not.toHaveProperty("scopeType");
      expect(conversationStart).not.toHaveProperty("visibility");
      expect(isTeamMember).not.toHaveBeenCalled();
    });
  });

  describe("when no team release is composed", () => {
    it("starts the conversation exactly as before", async () => {
      const fixture = newConversationFixture({ teamRelease: undefined });

      await LangyTurnService.create(fixture.deps).startConversationTurn({
        ...input,
        visibility: "team",
      });

      expect(conversationStartOf(fixture.acceptTurn)).not.toHaveProperty("visibility");
    });
  });

  describe("when the turn continues a conversation that already exists", () => {
    it("asks nothing about team Langy", async () => {
      const isTeamReleased = vi.fn(async () => true);
      const fixture = makeFixture({ teamRelease: { isTeamReleased } });

      await LangyTurnService.create(fixture.deps).startConversationTurn({
        ...input,
        visibility: "team",
      });

      expect(isTeamReleased).not.toHaveBeenCalled();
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
