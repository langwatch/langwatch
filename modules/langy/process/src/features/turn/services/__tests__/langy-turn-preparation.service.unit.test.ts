import {
  LANGY_CONVERSATION_STATUS,
  LangyAgentUnavailableError,
  LangyCredentialResolutionError,
  type LangyConversationVisibility,
  LangyModelNotAllowedError,
  LangyTurnInProgressError,
  langyWorkerCredentialsSchema,
  renderLangyTurnContext,
} from "@langwatch/langy-contract";
import {
  buildGuidedKickoffParts,
  findGuidedKickoffParts,
  type GuidedKickoffInput,
  type OnboardingApi,
} from "@langwatch/onboarding-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import {
  langyTurnDeps,
  type LangyTurnDepsOverrides,
  workerCredentials,
  conversationDetail,
} from "../../../../__tests__/support/langy-turn-deps.ts";
import type {
  LangyWorker,
  LangyWorkerDispatchInput,
  LangyWorkerProbeInput,
} from "../../../../channels/langy-worker.channel.ts";
import { langyTurnHandoffSchema } from "../../../../repositories/langy-live-turn.repository.ts";
import { LangyMemoryStore } from "../../../../repositories/memory/langy-memory.store.ts";
import { MemoryLangyPullRequestRepository } from "../../../../repositories/memory/memory.langy-pull-request.repository.ts";
import { LangyGuidedKickoffService } from "../../../../services/langy-guided-kickoff.service.ts";
import { LANGY_TEAM_READ } from "../../../../services/langy-team-read-gate.service.ts";
import type { LangyConversationService } from "../../../conversation/services/langy-conversation.service.ts";
import { LangyGithubPrPermitService } from "../../../github/services/langy-github-pr-permit.service.ts";
import { LangyGithubPrQuotaService } from "../../../github/services/langy-github-pr-quota.service.ts";
import { LangyTurnService, type StartConversationTurnInput } from "../langy-turn.service.ts";

/**
 * Spec: specs/langy/langy-worker-prewarm.feature
 */
function makeFixture(over: LangyTurnDepsOverrides = {}) {
  const findByIdVisible = vi.fn(async () =>
    conversationDetail({ status: LANGY_CONVERSATION_STATUS.IDLE }),
  );
  const findPendingHandoff = vi.fn(async () => null);
  const dispatch = vi.fn<LangyWorker["dispatch"]>(async () => "accepted");
  const acceptTurn = vi.fn(
    async (_input: Parameters<LangyConversationService["acceptTurn"]>[0]) => ({ turnId: "turn-1" }),
  );

  const deps = langyTurnDeps({
    conversations: {
      ensureConversation: vi.fn(async () => ({ id: "conversation-1", isNew: true })),
      findByIdVisible,
      findPendingHandoff,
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
    permits: { check: vi.fn(async () => ({ allowed: true, resetAt: 0 })) },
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
    handoffStore: { stash: vi.fn(async () => undefined) },
    messages: { findAllByConversation: vi.fn(async () => []) },
    ...over,
  });

  return { deps, findByIdVisible, findPendingHandoff, dispatch, acceptTurn };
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

describe("LangyTurnService.startConversationTurn", () => {
  describe("given the admission claims a brand new conversation", () => {
    /** @scenario The first message of a new conversation does not wait for its own projection */
    it("skips the projection and handoff reads for a new conversation", async () => {
      const fixture = makeFixture();

      const result = await LangyTurnService.create(fixture.deps).startConversationTurn(input);

      expect(result).toEqual({ conversationId: "conversation-1", turnId: "turn-1" });
      // Both reads are lag-tolerant: asked about a conversation whose
      // projection cannot exist yet, they would spend their whole grace
      // window before answering "not found" — a flat delay in front of
      // every first message.
      expect(fixture.findByIdVisible).not.toHaveBeenCalled();
      expect(fixture.findPendingHandoff).not.toHaveBeenCalled();
      expect(fixture.dispatch).toHaveBeenCalledOnce();
    });
  });
});

/**
 * Spec: specs/langy/team-conversation.feature (ADR-232 decision 8)
 */
describe("LangyTurnService.startConversationTurn turn keys", () => {
  function keyFixture({
    visibility,
    isTeamMember = true,
    origin = "interactive",
  }: {
    visibility: LangyConversationVisibility;
    isTeamMember?: boolean;
    /** A run conversation's reply is a read-only turn. */
    origin?: "interactive" | "run";
  }) {
    const dispatch = vi.fn<LangyWorker["dispatch"]>(async () => "accepted");
    const probe = vi.fn<(input: LangyWorkerProbeInput) => Promise<boolean>>(async () => true);
    const mint = vi.fn(async () => ({ token: "person-key", apiKeyId: "person-key-id" }));
    // As the credential service does: the team key is minted only on a member's answer.
    const mintTeamTurnKey = vi.fn(async ({ team }: { team: string }) => {
      if (team !== "member") throw new LangyCredentialResolutionError("not on the team");
      return { token: "team-key" };
    });
    const answer = isTeamMember ? LANGY_TEAM_READ.MEMBER : LANGY_TEAM_READ.NOT_MEMBER;
    const { deps } = makeFixture({
      teamGate: { ask: vi.fn(async () => answer) },
      conversations: {
        ensureConversation: vi.fn(async () => ({ id: "conversation-1", isNew: false, visibility })),
        findByIdVisible: vi.fn(async () =>
          conversationDetail({ status: LANGY_CONVERSATION_STATUS.IDLE, visibility, origin }),
        ),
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
        mintTeamTurnKey,
      },
      worker: { probe, dispatch, cancel: vi.fn(async () => undefined), warm: vi.fn() },
      sessionKeys: { mint, revoke: vi.fn(async () => undefined) },
    });
    const dispatchedKey = () => {
      const dispatched = dispatch.mock.calls[0]?.[0];
      return dispatched?.credentials as {
        langwatchApiKey?: string;
        langwatchApiKeyId?: string;
        langwatchKeyRole?: string;
      };
    };

    return { deps, dispatch, probe, mint, mintTeamTurnKey, dispatchedKey };
  }

  describe("when a team member sends a message in a team conversation", () => {
    /** @scenario "A team turn runs on a key held to its project" */
    it("runs on the project's team key, never borrowing a running worker's key", async () => {
      const fixture = keyFixture({ visibility: "team" });

      await LangyTurnService.create(fixture.deps).startConversationTurn(input);

      expect(fixture.mintTeamTurnKey).toHaveBeenCalledWith({
        projectId: "project-1",
        userId: "user-1",
        team: "member",
      });
      expect(fixture.mint).not.toHaveBeenCalled();
      expect(fixture.probe).not.toHaveBeenCalled();
      expect(fixture.dispatchedKey()).toMatchObject({
        langwatchApiKey: "team-key",
        langwatchKeyRole: "team",
      });
      expect(fixture.dispatchedKey()).not.toHaveProperty("langwatchApiKeyId");
    });
  });

  describe("when a read-only turn runs in a team conversation", () => {
    /** The unattended ways a turn keeps the unattended ceiling (ADR-232 decision 8). */
    const readOnlyTurns: {
      trigger: string;
      turn?: Partial<StartConversationTurnInput>;
    }[] = [
      {
        trigger: "an unattended run",
        turn: { unattended: { title: "Daily insights", countTurn: async () => undefined } },
      },
      {
        trigger: "a CI follow-up",
        turn: {
          ciFollowUp: {
            repositoryFullName: "acme/shop",
            prNumber: 12,
            headSha: "abc123",
            countTurn: async () => undefined,
          },
        },
      },
    ];

    /** @scenario "A read-only team turn keeps the read-only key" */
    it.each(readOnlyTurns)(
      "keeps the read-only key for $trigger and never mints the write-capable team key",
      async ({ turn }) => {
        const fixture = keyFixture({ visibility: "team" });

        await LangyTurnService.create(fixture.deps).startConversationTurn({ ...input, ...turn });

        expect(fixture.mintTeamTurnKey).not.toHaveBeenCalled();
        expect(fixture.probe).not.toHaveBeenCalled();
        expect(fixture.mint).toHaveBeenCalledWith(
          expect.objectContaining({ ceiling: "unattended" }),
        );
        expect(fixture.dispatchedKey()).toMatchObject({
          langwatchApiKey: "person-key",
          langwatchApiKeyId: "person-key-id",
          langwatchKeyRole: "read_only",
        });
      },
    );
  });

  describe("when a member replies in a run conversation", () => {
    // ADR-232 decision 19: a team run conversation takes a member's turn as any team turn.
    it("runs a team run conversation's reply on the write-capable team key", async () => {
      const fixture = keyFixture({ visibility: "team", origin: "run" });

      await LangyTurnService.create(fixture.deps).startConversationTurn(input);

      expect(fixture.mintTeamTurnKey).toHaveBeenCalledWith({
        projectId: "project-1",
        userId: "user-1",
        team: "member",
      });
      expect(fixture.mint).not.toHaveBeenCalled();
      expect(fixture.dispatchedKey()).toMatchObject({
        langwatchApiKey: "team-key",
        langwatchKeyRole: "team",
      });
    });

    it("keeps a private run conversation's reply on the read-only key", async () => {
      const fixture = keyFixture({ visibility: "private", origin: "run" });

      await LangyTurnService.create(fixture.deps).startConversationTurn(input);

      expect(fixture.mintTeamTurnKey).not.toHaveBeenCalled();
      expect(fixture.probe).not.toHaveBeenCalled();
      expect(fixture.mint).toHaveBeenCalledWith(expect.objectContaining({ ceiling: "unattended" }));
      expect(fixture.dispatchedKey()).toMatchObject({
        langwatchApiKey: "person-key",
        langwatchApiKeyId: "person-key-id",
        langwatchKeyRole: "read_only",
      });
    });
  });

  describe("when someone off the team sends a message in a team conversation", () => {
    it("refuses the turn before anything is dispatched", async () => {
      const fixture = keyFixture({ visibility: "team", isTeamMember: false });

      await expect(
        LangyTurnService.create(fixture.deps).startConversationTurn(input),
      ).rejects.toBeInstanceOf(LangyCredentialResolutionError);
      expect(fixture.dispatch).not.toHaveBeenCalled();
      expect(fixture.mint).not.toHaveBeenCalled();
    });
  });

  describe("when a team member sends a message in a private conversation", () => {
    // Today's rule, ADR-047's one-project key. Not bound: no scenario states it, and decision 13
    // ("A private turn runs on the person's own access") waits for sign-off.
    it("runs on the person's own session key and never asks for the team key", async () => {
      const fixture = keyFixture({ visibility: "private" });
      fixture.probe.mockResolvedValue(false);

      await LangyTurnService.create(fixture.deps).startConversationTurn(input);

      expect(fixture.mintTeamTurnKey).not.toHaveBeenCalled();
      expect(fixture.probe).toHaveBeenCalledWith(
        expect.objectContaining({ langwatchKeyRole: "person" }),
      );
      expect(fixture.mint).toHaveBeenCalledWith(
        expect.objectContaining({ session: input.session, projectId: "project-1" }),
      );
      expect(fixture.mint).not.toHaveBeenCalledWith(
        expect.objectContaining({ ceiling: "unattended" }),
      );
      expect(fixture.dispatchedKey()).toMatchObject({
        langwatchApiKey: "person-key",
        langwatchApiKeyId: "person-key-id",
        langwatchKeyRole: "person",
      });
    });
  });
});

/**
 * Spec: specs/langy/langy-ui-actions.feature
 */
describe("LangyTurnService.startConversationTurn ui-action surface", () => {
  describe("when the page the user is on accepts live UI actions", () => {
    /** The chip kind that maps to a page manifest today. */
    const experimentContext = {
      pageContext: [{ kind: "experiment" as const, ref: "my-exp", label: "my-exp" }],
    } as StartConversationTurnInput["turnContext"];

    const promptFor = async (isSurfaceOpen: boolean) => {
      const fixture = makeFixture({
        context: { render: renderLangyTurnContext },
        uiActionSurface: { resolve: vi.fn(async () => isSurfaceOpen) },
      });
      await LangyTurnService.create(fixture.deps).startConversationTurn({
        ...input,
        turnContext: experimentContext,
      });
      expect(fixture.dispatch).toHaveBeenCalledOnce();
      const dispatched = fixture.dispatch.mock.calls[0]?.[0];
      return dispatched?.prompt;
    };

    it("offers the UI-action commands while the surface is open", async () => {
      expect(await promptFor(true)).toContain("langwatch ui actions");
    });

    /** @scenario With page control rolled back, the agent is never offered the ui commands */
    it("stays quiet about them while the surface is closed", async () => {
      // The dispatch route answers a dark 404 with the flag off, so naming the
      // commands would send the agent to a path that looks undeployed.
      const prompt = await promptFor(false);
      expect(prompt).not.toContain("langwatch ui actions");
      // The rest of the screen context still travels.
      expect(prompt).toContain("my-exp");
    });

    /** @scenario A flag-store blip must not stop the turn, and must not advertise a surface it could not confirm */
    it("starts the turn with the channel closed when the flag store fails", async () => {
      const fixture = makeFixture({
        context: { render: renderLangyTurnContext },
        uiActionSurface: {
          resolve: vi.fn(async () => {
            throw new Error("flag store unavailable");
          }),
        },
      });

      await LangyTurnService.create(fixture.deps).startConversationTurn({
        ...input,
        turnContext: experimentContext,
      });

      const dispatched = fixture.dispatch.mock.calls[0]?.[0];
      expect(dispatched?.prompt).not.toContain("langwatch ui actions");
      expect(dispatched?.prompt).toContain("my-exp");
    });
  });
});

/**
 * The acceptance command and the fast-path dispatch are what
 * LangyTurnPreparationService.prepareAndDispatch exists to produce, atomically
 * with the durable admission commit — the golden path a turn takes end to end.
 */
describe("LangyTurnPreparationService golden path", () => {
  /** @scenario A turn handoff written during a rolling deploy parses on either release */
  it("stashes a handoff the previous release can still parse", async () => {
    const stashed: unknown[] = [];
    const fixture = makeFixture({
      handoffStore: {
        stash: async (handoff: unknown) => {
          stashed.push(handoff);
        },
      },
    });

    await LangyTurnService.create(fixture.deps).startConversationTurn(input);

    expect(stashed).toHaveLength(1);
    expect(langyTurnHandoffSchema.required({ permitReserved: true }).validate(stashed[0])).toBe(
      true,
    );
  });

  it("commits one atomic message + acceptance command and fast-dispatches it", async () => {
    const fixture = makeFixture();

    const result = await LangyTurnService.create(fixture.deps).startConversationTurn(input);

    expect(result).toEqual({ conversationId: "conversation-1", turnId: "turn-1" });
    expect(fixture.acceptTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        questionParts: [{ type: "text", text: "hello" }],
        userMessage: expect.objectContaining({
          role: "user",
          parts: [{ type: "text", text: "hello" }],
        }),
      }),
    );
    expect(fixture.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project-1",
        userId: "user-1",
        conversationId: "conversation-1",
        turnId: "turn-1",
      }),
    );
  });

  it("atomically prefixes a new conversation with its owner and run token", async () => {
    const fixture = makeFixture();

    await LangyTurnService.create(fixture.deps).startConversationTurn(input);

    expect(fixture.acceptTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationStart: expect.objectContaining({
          userId: "user-1",
          runToken: expect.any(String),
        }),
        userMessage: expect.objectContaining({ role: "user" }),
      }),
    );
  });

  /** @scenario "A new conversation takes its placeholder title in sentence case" */
  /** @scenario "An ordinary first message still gets its placeholder title" */
  it("records the first message as a sentence-case placeholder and chooses no title at creation", async () => {
    const fixture = makeFixture();

    await LangyTurnService.create(fixture.deps).startConversationTurn({
      ...input,
      messages: [{ role: "user", parts: [{ type: "text", text: "pricing question" }] }],
    });

    expect(fixture.acceptTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationStart: expect.objectContaining({ title: null }),
        userMessage: expect.objectContaining({ title: "Pricing question" }),
      }),
    );
  });

  describe("when the guided onboarding kickoff starts the conversation", () => {
    /** @scenario "The kickoff names its conversation Getting started" */
    it("creates the conversation titled Getting started, never after the brief", async () => {
      const fixture = makeFixture();

      await LangyTurnService.create(fixture.deps).startConversationTurn({
        ...input,
        messages: [
          {
            role: "user",
            parts: [
              { type: "guided-onboarding-kickoff", input: { path: "llmops" } },
              { type: "text", text: "A long brief the model reads about the tour." },
            ],
          },
        ],
      });

      expect(fixture.acceptTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationStart: expect.objectContaining({ title: "Getting started" }),
          userMessage: expect.objectContaining({ title: "Getting started" }),
        }),
      );
    });
  });

  /** @scenario "A retry re-drives the turn instead of re-posting the message" */
  it("runs a retry against the message already on record and records no second copy", async () => {
    const fixture = makeFixture();

    await LangyTurnService.create(fixture.deps).startConversationTurn({
      ...input,
      isRetry: true,
    });

    expect(fixture.acceptTurn).toHaveBeenCalledOnce();
    expect(fixture.acceptTurn).toHaveBeenCalledWith(
      expect.objectContaining({ questionParts: input.messages[0]!.parts }),
    );
    expect(fixture.acceptTurn).toHaveBeenCalledWith(
      expect.not.objectContaining({ userMessage: expect.anything() }),
    );
  });

  describe("given a turn stopped because GitHub was not connected and the user then connects it", () => {
    const githubCredentials = (githubToken: string | undefined) => ({
      getOrProvision: vi.fn(async () =>
        workerCredentials({
          organizationId: "organization-1",
          ...(githubToken ? { githubToken, githubLogin: "octocat" } : {}),
        }),
      ),
      findEgressAllowlist: vi.fn(async () => null),
      resolveMirrorTier: vi.fn(async () => "content" as const),
      findModelsAllowed: vi.fn(async () => null),
    });

    /** @scenario "Connecting GitHub resumes the turn without a duplicate message" */
    it("re-drives it with the token in place, reading the cap once and no second copy of the message", async () => {
      const check = vi.fn(async () => ({ allowed: true, resetAt: 0 }));
      const before = makeFixture({
        credentials: githubCredentials(undefined),
        permits: { check },
      });
      await LangyTurnService.create(before.deps).startConversationTurn({ ...input });
      expect(check).not.toHaveBeenCalled();

      const after = makeFixture({
        credentials: githubCredentials("gh-token"),
        permits: { check },
      });
      await LangyTurnService.create(after.deps).startConversationTurn({
        ...input,
        isRetry: true,
      });

      expect(check).toHaveBeenCalledTimes(1);
      expect(after.acceptTurn).toHaveBeenCalledWith(
        expect.not.objectContaining({ userMessage: expect.anything() }),
      );
      expect(after.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          credentials: expect.objectContaining({ githubToken: "gh-token" }),
        }),
      );
    });
  });

  describe("given more code turns in a day than the pull request cap, none of which opened one", () => {
    /** @scenario "A code turn that opens no pull request spends nothing of the daily cap" */
    it("still hands the next turn the GitHub token", async () => {
      const cap = LangyGithubPrPermitService.create(
        LangyGithubPrQuotaService.create({
          pullRequests: MemoryLangyPullRequestRepository.create(LangyMemoryStore.create()),
        }),
      );
      const permits = { check: (input: { userId: string }) => cap.check(input) };
      const githubCredentials = {
        getOrProvision: vi.fn(async () =>
          workerCredentials({
            organizationId: "organization-1",
            githubToken: "gh-token",
            githubLogin: "octocat",
          }),
        ),
        findEgressAllowlist: vi.fn(async () => null),
        resolveMirrorTier: vi.fn(async () => "content" as const),
        findModelsAllowed: vi.fn(async () => null),
      };

      for (let turn = 0; turn < 25; turn += 1) {
        const fixture = makeFixture({ credentials: githubCredentials, permits, perDayPrCap: 20 });
        await LangyTurnService.create(fixture.deps).startConversationTurn({ ...input });
        expect(fixture.dispatch).toHaveBeenCalledWith(
          expect.objectContaining({
            prompt: expect.not.stringContaining("USER PR CAP REACHED"),
            credentials: expect.objectContaining({ githubToken: "gh-token" }),
          }),
        );
      }
    });
  });

  describe("given one pull request opened today and many card clicks and retries after it", () => {
    /** @scenario "Clicking a card or Try again spends nothing of the daily cap" */
    it("counts only the opened pull request, however many turns the cards started", async () => {
      const store = LangyMemoryStore.create();
      store.pullRequests.set("acme/retriever#4", {
        projectId: "project-1",
        conversationId: "conversation-1",
        userId: "user-1",
        openedAt: Date.now(),
      });
      const quota = LangyGithubPrQuotaService.create({
        pullRequests: MemoryLangyPullRequestRepository.create(store),
      });
      const cap = LangyGithubPrPermitService.create(quota);
      const permits = { check: (permitInput: { userId: string }) => cap.check(permitInput) };
      const githubCredentials = {
        getOrProvision: vi.fn(async () =>
          workerCredentials({
            organizationId: "organization-1",
            githubToken: "gh-token",
            githubLogin: "octocat",
          }),
        ),
        findEgressAllowlist: vi.fn(async () => null),
        resolveMirrorTier: vi.fn(async () => "content" as const),
        findModelsAllowed: vi.fn(async () => null),
      };

      for (let click = 0; click < 25; click += 1) {
        const fixture = makeFixture({ credentials: githubCredentials, permits, perDayPrCap: 20 });
        await LangyTurnService.create(fixture.deps).startConversationTurn({
          ...input,
          isRetry: click % 2 === 0,
        });
        expect(fixture.dispatch).toHaveBeenCalledWith(
          expect.objectContaining({
            credentials: expect.objectContaining({ githubToken: "gh-token" }),
          }),
        );
      }

      await expect(quota.usage({ userId: "user-1", limit: 20 })).resolves.toMatchObject({
        allowed: true,
        remaining: 19,
      });
    });
  });

  describe("given the user already opened the per-day maximum of pull requests", () => {
    /** @scenario "The API process counts the daily pull-request cap from the pull requests Langy opened" */
    it("tells the turn the real per-day cap and the hour it resets", async () => {
      const fixture = makeFixture({
        credentials: {
          getOrProvision: vi.fn(async () =>
            workerCredentials({
              organizationId: "organization-1",
              githubToken: "gh-token",
              githubLogin: "octocat",
            }),
          ),
          findEgressAllowlist: vi.fn(async () => null),
          resolveMirrorTier: vi.fn(async () => "content" as const),
          findModelsAllowed: vi.fn(async () => null),
        },
        permits: { check: vi.fn(async () => ({ allowed: false, resetAt: 0 })) },
      });

      await LangyTurnService.create(fixture.deps).startConversationTurn({ ...input });

      const dispatched = fixture.dispatch.mock.calls[0]![0] as { prompt: string };
      expect(dispatched.prompt).toContain("of 5 GitHub pull requests");
      expect(dispatched.prompt).not.toContain("of 0 GitHub pull requests");
    });

    /** @scenario "Per-user daily PR cap stops runaway loops" */
    it("reports the cap is reached and dispatches the turn without a GitHub token", async () => {
      const fixture = makeFixture({
        credentials: {
          getOrProvision: vi.fn(async () =>
            workerCredentials({
              organizationId: "organization-1",
              githubToken: "gh-token",
              githubLogin: "octocat",
            }),
          ),
          findEgressAllowlist: vi.fn(async () => null),
          resolveMirrorTier: vi.fn(async () => "content" as const),
          findModelsAllowed: vi.fn(async () => null),
        },
        permits: { check: vi.fn(async () => ({ allowed: false, resetAt: 0 })) },
      });

      await LangyTurnService.create(fixture.deps).startConversationTurn({ ...input });

      expect(fixture.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: expect.stringContaining("USER PR CAP REACHED"),
          credentials: expect.not.objectContaining({ githubToken: expect.anything() }),
        }),
      );
      expect(fixture.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: expect.stringContaining("Do not call any tool that opens a PR."),
        }),
      );
    });
  });

  it("omits message_recorded when explicitly re-driving an existing message", async () => {
    const fixture = makeFixture();

    await LangyTurnService.create(fixture.deps).startConversationTurn({
      ...input,
      isRetry: true,
    });

    expect(fixture.acceptTurn).toHaveBeenCalledWith(
      expect.not.objectContaining({ userMessage: expect.anything() }),
    );
  });

  it("does not mint when the principal-bound worker probe hits", async () => {
    const mint = vi.fn(async () => ({ token: "session-key", apiKeyId: "key-1" }));
    const probe = vi.fn(async () => true);
    const dispatch = vi.fn(async () => "accepted" as const);
    const fixture = makeFixture({
      worker: {
        probe,
        dispatch,
        cancel: vi.fn(async () => undefined),
        warm: vi.fn(async () => undefined),
      },
      sessionKeys: { mint, revoke: vi.fn(async () => undefined) },
    });

    await LangyTurnService.create(fixture.deps).startConversationTurn(input);

    expect(mint).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ intent: "continue" }));
  });

  it("reads the GitHub pull request cap before probing the worker signature", async () => {
    const order: string[] = [];
    const check = vi.fn(async () => {
      order.push("permit");
      return { allowed: false, resetAt: Date.now() + 60_000 };
    });
    const probe = vi.fn(async ({ hasGithubAuth }: { hasGithubAuth: boolean }) => {
      order.push(`probe:${String(hasGithubAuth)}`);
      return false;
    });
    const dispatch = vi.fn(async () => "accepted" as const);
    const fixture = makeFixture({
      credentials: {
        getOrProvision: vi.fn(async () =>
          workerCredentials({
            organizationId: "organization-1",
            githubToken: "gh-token",
            githubLogin: "octocat",
          }),
        ),
        findEgressAllowlist: vi.fn(async () => null),
        resolveMirrorTier: vi.fn(async () => "content" as const),
        findModelsAllowed: vi.fn(async () => null),
      },
      permits: { check },
      worker: {
        probe,
        dispatch,
        cancel: vi.fn(async () => undefined),
        warm: vi.fn(async () => undefined),
      },
    });

    await LangyTurnService.create(fixture.deps).startConversationTurn(input);

    expect(order).toEqual(["permit", "probe:false"]);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        credentials: expect.not.objectContaining({ githubToken: expect.anything() }),
      }),
    );
  });

  /** @scenario The warm and the turn's probe carry the same disabled skills */
  it("probes for a worker with the same disabled skills the dispatch sends", async () => {
    const probe = vi.fn(async (_input: LangyWorkerProbeInput) => false);
    const dispatch = vi.fn(async (_input: LangyWorkerDispatchInput) => "accepted" as const);
    const fixture = makeFixture({
      skillGates: { resolveDisabled: vi.fn(async () => ["dashboard-widgets"]) },
      worker: {
        probe,
        dispatch,
        cancel: vi.fn(async () => undefined),
        warm: vi.fn(async () => undefined),
      },
    });

    await LangyTurnService.create(fixture.deps).startConversationTurn(input);

    const probeArgs = probe.mock.calls[0]![0];
    const dispatched = dispatch.mock.calls[0]![0];
    expect(probeArgs.disabledSkillIds).toContain("dashboard-widgets");
    expect(probeArgs.disabledSkillIds).toEqual(
      langyWorkerCredentialsSchema.parse(dispatched.credentials).disabledSkillIds,
    );
  });

  it("keeps the projection guard only as rollout defence and aborts its claim", async () => {
    const abort = vi.fn(async () => undefined);
    const fixture = makeFixture({
      conversations: {
        ensureConversation: vi.fn(async () => ({ id: "conversation-1", isNew: false })),
        findByIdVisible: vi.fn(async () =>
          conversationDetail({ status: LANGY_CONVERSATION_STATUS.RUNNING }),
        ),
        findPendingHandoff: vi.fn(async () => null),
        findRunToken: vi.fn(async () => "run-token"),
        acceptTurn: vi.fn(async () => ({ turnId: "turn-1" })),
        finalizeTurn: vi.fn(async () => ({ messageId: "message-1" })),
      },
      admission: {
        claim: vi.fn(async () => ({
          kind: "claimed" as const,
          claimToken: "claim-1",
          conversationId: "conversation-1",
          turnId: "turn-1",
        })),
        commit: vi.fn(async () => undefined),
        abort,
        release: vi.fn(async () => undefined),
      },
    });

    await expect(
      LangyTurnService.create(fixture.deps).startConversationTurn(input),
    ).rejects.toBeInstanceOf(LangyTurnInProgressError);

    expect(abort).toHaveBeenCalledOnce();
    expect(fixture.dispatch).not.toHaveBeenCalled();
  });

  /** @scenario "Invalid modelOverride never reads the daily cap" */
  it("rejects a disallowed model and releases the admission", async () => {
    const abort = vi.fn(async () => undefined);
    const check = vi.fn(async () => ({ allowed: true, resetAt: 0 }));
    const fixture = makeFixture({
      credentials: {
        getOrProvision: vi.fn(async () => workerCredentials({ organizationId: "organization-1" })),
        findEgressAllowlist: vi.fn(async () => null),
        resolveMirrorTier: vi.fn(async () => "content" as const),
        findModelsAllowed: vi.fn(async () => ["openai/gpt-5-mini"]),
      },
      permits: { check },
      admission: {
        claim: vi.fn(async () => ({
          kind: "claimed" as const,
          claimToken: "claim-1",
          conversationId: "conversation-1",
          turnId: "turn-1",
        })),
        commit: vi.fn(async () => undefined),
        abort,
        release: vi.fn(async () => undefined),
      },
    });

    await expect(
      LangyTurnService.create(fixture.deps).startConversationTurn({
        ...input,
        modelOverride: "evil/model",
      }),
    ).rejects.toMatchObject({ code: "langy_model_not_allowed", httpStatus: 400 });

    expect(abort).toHaveBeenCalledOnce();
    expect(check).not.toHaveBeenCalled();
  });

  it("rejects a resolved default that is not on the allowlist before dispatch", async () => {
    const fixture = makeFixture({
      models: { resolve: vi.fn(async () => ({ modelId: "anthropic/claude-opus-4-8" })) },
      credentials: {
        getOrProvision: vi.fn(async () => workerCredentials({ organizationId: "organization-1" })),
        findEgressAllowlist: vi.fn(async () => null),
        resolveMirrorTier: vi.fn(async () => "content" as const),
        findModelsAllowed: vi.fn(async () => ["openai/gpt-5-mini"]),
      },
    });

    await expect(
      LangyTurnService.create(fixture.deps).startConversationTurn(input),
    ).rejects.toBeInstanceOf(LangyModelNotAllowedError);

    expect(fixture.dispatch).not.toHaveBeenCalled();
  });

  it("revokes the key and aborts when acceptance fails", async () => {
    const revoke = vi.fn(async () => undefined);
    const abort = vi.fn(async () => undefined);
    const acceptTurn = vi.fn(async () => {
      throw new Error("event store failed");
    });
    const fixture = makeFixture({
      credentials: {
        getOrProvision: vi.fn(async () =>
          workerCredentials({
            organizationId: "organization-1",
            githubToken: "gh-token",
          }),
        ),
        findEgressAllowlist: vi.fn(async () => null),
        resolveMirrorTier: vi.fn(async () => "content" as const),
        findModelsAllowed: vi.fn(async () => null),
      },
      conversations: {
        ensureConversation: vi.fn(async () => ({ id: "conversation-1", isNew: false })),
        findByIdVisible: vi.fn(async () =>
          conversationDetail({ status: LANGY_CONVERSATION_STATUS.IDLE }),
        ),
        findPendingHandoff: vi.fn(async () => null),
        findRunToken: vi.fn(async () => "run-token"),
        acceptTurn,
        finalizeTurn: vi.fn(async () => ({ messageId: "message-1" })),
      },
      sessionKeys: {
        mint: vi.fn(async () => ({ token: "session-key", apiKeyId: "key-1" })),
        revoke,
      },
      admission: {
        claim: vi.fn(async () => ({
          kind: "claimed" as const,
          claimToken: "claim-1",
          conversationId: "conversation-1",
          turnId: "turn-1",
        })),
        commit: vi.fn(async () => undefined),
        abort,
        release: vi.fn(async () => undefined),
      },
    });

    await expect(
      LangyTurnService.create(fixture.deps).startConversationTurn(input),
    ).rejects.toMatchObject({ code: "langy_agent_unavailable" });

    expect(fixture.dispatch).not.toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledWith({ apiKeyId: "key-1", projectId: "project-1" });
    expect(abort).toHaveBeenCalledOnce();
  });

  it("does not fast-dispatch until the durable replay receipt commits", async () => {
    let resolveCommit!: () => void;
    const commit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveCommit = resolve;
        }),
    );
    const fixture = makeFixture({
      admission: {
        claim: vi.fn(async () => ({
          kind: "claimed" as const,
          claimToken: "claim-1",
          conversationId: "conversation-1",
          turnId: "turn-1",
        })),
        commit,
        confirmAccepted: vi.fn(async () => undefined),
        abort: vi.fn(async () => undefined),
        release: vi.fn(async () => undefined),
      },
    });

    const result = LangyTurnService.create(fixture.deps).startConversationTurn(input);
    await vi.waitFor(() => expect(commit).toHaveBeenCalledOnce());
    expect(fixture.dispatch).not.toHaveBeenCalled();
    resolveCommit();
    await result;
    expect(fixture.dispatch).toHaveBeenCalledOnce();
  });

  it("leaves eager dispatch to the outbox when receipt commit is unconfirmed", async () => {
    const fixture = makeFixture({
      admission: {
        claim: vi.fn(async () => ({
          kind: "claimed" as const,
          claimToken: "claim-1",
          conversationId: "conversation-1",
          turnId: "turn-1",
        })),
        commit: vi.fn(async () => {
          throw new Error("postgres unavailable");
        }),
        confirmAccepted: vi.fn(async () => undefined),
        abort: vi.fn(async () => undefined),
        release: vi.fn(async () => undefined),
      },
    });

    await expect(
      LangyTurnService.create(fixture.deps).startConversationTurn(input),
    ).resolves.toEqual({ conversationId: "conversation-1", turnId: "turn-1" });

    expect(fixture.acceptTurn).toHaveBeenCalledOnce();
    expect(fixture.dispatch).not.toHaveBeenCalled();
  });

  it("consumes a pending handoff in the same acceptance command", async () => {
    const acceptTurn = vi.fn(async () => ({ turnId: "turn-1" }));
    const fixture = makeFixture({
      conversations: {
        ensureConversation: vi.fn(async () => ({ id: "conversation-1", isNew: false })),
        findByIdVisible: vi.fn(async () =>
          conversationDetail({ status: LANGY_CONVERSATION_STATUS.IDLE }),
        ),
        findPendingHandoff: vi.fn(async () => ({ turnId: "old-turn", token: "checkpoint" })),
        findRunToken: vi.fn(async () => "run-token"),
        acceptTurn,
        finalizeTurn: vi.fn(async () => ({ messageId: "message-1" })),
      },
    });

    await LangyTurnService.create(fixture.deps).startConversationTurn(input);

    expect(acceptTurn).toHaveBeenCalledWith(
      expect.objectContaining({ consumeHandoffTurnId: "old-turn" }),
    );
    expect(fixture.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ intent: "revive", resumeToken: "checkpoint" }),
    );
  });
});

/**
 * The runToken is the HMAC key the worker signs every frame with, and the relay verifies
 * against.
 */
describe("when the conversation's runToken cannot be resolved", () => {
  /** @scenario Langy reports the agent unavailable instead of hanging the turn */
  it("refuses the turn when the runToken read fails", async () => {
    const fixture = makeFixture({
      conversations: {
        ensureConversation: vi.fn(async () => ({ id: "conversation-1", isNew: false })),
        findByIdVisible: vi.fn(async () =>
          conversationDetail({ status: LANGY_CONVERSATION_STATUS.IDLE }),
        ),
        findPendingHandoff: vi.fn(async () => null),
        findRunToken: vi.fn(async () => {
          throw new Error("postgres unavailable");
        }),
        acceptTurn: vi.fn(async () => ({ turnId: "turn-1" })),
        finalizeTurn: vi.fn(async () => ({ messageId: "message-1" })),
      },
    });

    await expect(
      LangyTurnService.create(fixture.deps).startConversationTurn(input),
    ).rejects.toBeInstanceOf(LangyAgentUnavailableError);

    expect(fixture.dispatch).not.toHaveBeenCalled();
  });

  /** @scenario Langy reports the agent unavailable instead of hanging the turn */
  it("refuses the turn when the conversation carries no runToken", async () => {
    const fixture = makeFixture({
      conversations: {
        ensureConversation: vi.fn(async () => ({ id: "conversation-1", isNew: false })),
        findByIdVisible: vi.fn(async () =>
          conversationDetail({ status: LANGY_CONVERSATION_STATUS.IDLE }),
        ),
        findPendingHandoff: vi.fn(async () => null),
        findRunToken: vi.fn(async (): Promise<string | null> => null),
        acceptTurn: vi.fn(async () => ({ turnId: "turn-1" })),
        finalizeTurn: vi.fn(async () => ({ messageId: "message-1" })),
      },
    });

    await expect(
      LangyTurnService.create(fixture.deps).startConversationTurn(input),
    ).rejects.toBeInstanceOf(LangyAgentUnavailableError);

    expect(fixture.dispatch).not.toHaveBeenCalled();
  });

  /** @scenario Langy reports the agent unavailable instead of hanging the turn */
  it("never dispatches a turn with a falsy runToken", async () => {
    const fixture = makeFixture({
      conversations: {
        ensureConversation: vi.fn(async () => ({ id: "conversation-1", isNew: false })),
        findByIdVisible: vi.fn(async () =>
          conversationDetail({ status: LANGY_CONVERSATION_STATUS.IDLE }),
        ),
        findPendingHandoff: vi.fn(async () => null),
        findRunToken: vi.fn(async (): Promise<string | null> => ""),
        acceptTurn: vi.fn(async () => ({ turnId: "turn-1" })),
        finalizeTurn: vi.fn(async () => ({ messageId: "message-1" })),
      },
    });

    await expect(
      LangyTurnService.create(fixture.deps).startConversationTurn(input),
    ).rejects.toBeInstanceOf(LangyAgentUnavailableError);

    expect(fixture.dispatch).not.toHaveBeenCalled();
  });

  describe("given the panel composed the kickoff before the tour's key was recorded", () => {
    const snapshot: GuidedKickoffInput = {
      path: "gateway",
      paths: ["gateway"],
      orgName: "Acme",
      firstName: "Ada",
      tourStatus: "completed",
    };
    const stored = {
      paths: ["gateway" as const, "llmops" as const],
      donePaths: [],
      provider: "OpenAI",
      providerModel: "gpt-5",
      gatewayUrl: "https://gateway.example/v1",
      virtualKeyName: "production-app",
      virtualKeyPreview: "vk-lw-abc",
      virtualKeyRevealId: "reveal-1",
      variant: "guided" as const,
    };
    const kickoffInput = () => ({
      ...input,
      messages: [
        { role: "user" as const, parts: [...buildGuidedKickoffParts({ input: snapshot })] },
      ],
    });
    const start = async (getGuidedState: OnboardingApi["getGuidedState"]) => {
      const kickoff = LangyGuidedKickoffService.create({
        onboarding: createApiFixture<OnboardingApi>({ getGuidedState }, "onboarding"),
      });
      const fixture = makeFixture({ guidedKickoff: { settle: (args) => kickoff.settle(args) } });
      await LangyTurnService.create(fixture.deps).startConversationTurn(kickoffInput());
      const accepted = fixture.acceptTurn.mock.calls[0]?.[0];
      return { fixture, parts: accepted?.userMessage?.parts ?? [] };
    };

    /** @scenario "The brief's state lines are settled on the server from the stored guided state" */
    it("records the kickoff with the stored key, picks, provider and gateway, keeping the panel's own facts", async () => {
      const getGuidedState = vi.fn(async () => stored);

      const { parts } = await start(getGuidedState);

      expect(getGuidedState).toHaveBeenCalledWith({
        organizationId: "organization-1",
        userId: "user-1",
      });
      const [recorded] = findGuidedKickoffParts(parts);
      expect(recorded).toMatchObject({
        virtualKeyName: "production-app",
        virtualKeyPreview: "vk-lw-abc",
        virtualKeyRevealId: "reveal-1",
        paths: ["gateway", "llmops"],
        provider: "OpenAI",
        providerModel: "gpt-5",
        gatewayUrl: "https://gateway.example/v1",
        orgName: "Acme",
        firstName: "Ada",
        tourStatus: "completed",
      });
      expect(JSON.stringify(parts)).toContain("reveal id reveal-1");
    });

    /** @scenario "The prompt the model reads is the settled brief, not the panel's snapshot" */
    it("hands the worker a prompt with the settled Virtual key line and never none minted", async () => {
      const { fixture } = await start(vi.fn(async () => stored));

      const prompt = fixture.dispatch.mock.calls[0]?.[0].prompt;
      expect(prompt).toContain(
        "Virtual key: production-app is live (preview vk-lw-abc, reveal id reveal-1)",
      );
      expect(prompt).not.toContain("none minted");
    });

    /** @scenario "The turn text of the kickoff message is the brief alone" */
    it("reads the brief as the turn text and nothing of the typed part", async () => {
      const { fixture, parts } = await start(vi.fn(async () => stored));

      const brief = (parts[1] as { text: string }).text;
      const prompt = fixture.dispatch.mock.calls[0]?.[0].prompt ?? "";
      expect(prompt.endsWith(brief)).toBe(true);
      expect(prompt).not.toContain("guided-onboarding-kickoff");
    });

    /** @scenario "A kickoff the guided state cannot be read for goes out as the panel composed it" */
    it("sends the kickoff as composed when the guided state cannot be read", async () => {
      const { fixture, parts } = await start(
        vi.fn(async () => {
          throw new Error("guided state unavailable");
        }),
      );

      expect(fixture.dispatch).toHaveBeenCalledOnce();
      expect(parts).toEqual(buildGuidedKickoffParts({ input: snapshot }));
    });
  });
});
