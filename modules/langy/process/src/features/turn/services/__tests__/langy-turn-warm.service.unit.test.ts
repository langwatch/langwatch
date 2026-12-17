/**
 * The panel-open pre-warm (specs/langy/langy-worker-prewarm.feature): the warm resolves the same
 * credential surface a turn would, probes, mints a session key only on a probe miss, and never lets
 * a failure reach the caller.
 */
import {
  LangyConversationIdUnadoptableError,
  LangyModelNotConfiguredError,
  LangySessionKeyScopeError,
  langyWorkerCredentialsSchema,
} from "@langwatch/langy-contract";
import { describe, expect, it, vi } from "vitest";

import {
  conversationDetail,
  langyTurnDependencies,
  type LangyTurnDepsOverrides,
  projectsOfKind,
  workerCredentials,
} from "../../../../__tests__/support/langy-turn-deps.ts";
import type {
  LangyWorkerProbeInput,
  LangyWorkerWarmInput,
} from "../../../../channels/langy-worker.channel.ts";
import { LangyFinalPartsService } from "../../../../services/langy-final-parts.service.ts";
import { LangyTurnWarmService } from "../langy-turn-warm.service.ts";

const logger = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  child: vi.fn(),
}));
vi.mock("@langwatch/observability", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createLogger: () => logger,
}));

const SESSION = { user: { id: "user-1" } };

function makeDeps(over: LangyTurnDepsOverrides = {}) {
  const ensureConversation = vi.fn(async () => ({
    id: "conv-warm",
    isNew: true,
  }));
  const probe = vi.fn<(input: LangyWorkerProbeInput) => Promise<boolean>>(async () => false);
  const warm = vi.fn<(input: LangyWorkerWarmInput) => Promise<void>>(async () => {});
  const dispatch = vi.fn(async () => "accepted" as const);
  const cancel = vi.fn(async () => {});
  const mintSessionKey = vi.fn(async () => ({
    token: "sk-lw-warm",
    apiKeyId: "key-warm",
  }));
  const checkPermit = vi.fn(async () => ({ allowed: true, resetAt: 0 }));
  const getOrProvision = vi.fn(async () =>
    workerCredentials({
      organizationId: "org-1",
      llmVirtualKey: "vk",
      langwatchEndpoint: "http://lw",
      gatewayBaseUrl: "http://gw",
    }),
  );
  const getModelsAllowed = vi.fn(async (): Promise<string[] | null> => null);

  const conversations = { ensureConversation };
  const credentials = {
    getOrProvision,
    findEgressAllowlist: vi.fn(async () => null),
    resolveMirrorTier: vi.fn(async () => "content" as const),
    findModelsAllowed: getModelsAllowed,
  };

  const deps = langyTurnDependencies({
    conversations,
    credentials,
    models: { resolve: vi.fn(async () => ({ modelId: "openai/gpt-5-mini" })) },
    worker: { probe, warm, dispatch, cancel },
    permits: {
      check: checkPermit,
    },
    perDayPrCap: 5,
    sessionKeys: { mint: mintSessionKey, revoke: vi.fn(async () => {}) },
    admission: {},
    messages: null,
    ...over,
    finalParts: LangyFinalPartsService.create(),
  });

  return {
    deps,
    mocks: {
      ensureConversation,
      probe,
      warm,
      dispatch,
      mintSessionKey,
      checkPermit,
      getOrProvision,
      getModelsAllowed,
    },
  };
}

function warmInput(over: Record<string, unknown> = {}) {
  return {
    projectId: "proj-1",
    session: SESSION,
    requestedConversationId: null,
    ...over,
  };
}

describe("LangyTurnWarmService.warmConversationWorker", () => {
  describe("given no worker is running for the conversation", () => {
    /** @scenario A warm with no live worker mints a key and spawns */
    it("mints a session key exactly once and warms the manager with it", async () => {
      const { deps, mocks } = makeDeps();
      const service = LangyTurnWarmService.create(deps);

      const result = await service.warmConversationWorker(warmInput());

      expect(result).toEqual({ conversationId: "conv-warm", warmed: true });
      expect(mocks.mintSessionKey).toHaveBeenCalledTimes(1);
      expect(mocks.warm).toHaveBeenCalledTimes(1);
      const warmArgs = mocks.warm.mock.calls[0]![0] as {
        conversationId: string;
        modelOverride?: string;
        credentials: { langwatchApiKey?: string };
      };
      expect(warmArgs.conversationId).toBe("conv-warm");
      expect(warmArgs.modelOverride).toBe("openai/gpt-5-mini");
      expect(warmArgs.credentials.langwatchApiKey).toBe("sk-lw-warm");
    });

    /** @scenario A warm for a fresh chat returns a server-minted conversation id */
    it("returns the id ensureConversation minted for the fresh chat", async () => {
      const { deps, mocks } = makeDeps();
      const service = LangyTurnWarmService.create(deps);

      const result = await service.warmConversationWorker(warmInput());

      expect(mocks.ensureConversation).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: "proj-1",
          userId: "user-1",
          conversationId: null,
        }),
      );
      expect(result.conversationId).toBe("conv-warm");
    });

    /** @scenario The warm hands the manager what revocation needs */
    it("rides the minted key id in the warm credentials so worker death can revoke it", async () => {
      const { deps, mocks } = makeDeps();
      const service = LangyTurnWarmService.create(deps);

      await service.warmConversationWorker(warmInput());

      const warmArgs = mocks.warm.mock.calls[0]![0] as {
        credentials: { langwatchApiKeyId?: string };
      };
      expect(warmArgs.credentials.langwatchApiKeyId).toBe("key-warm");
    });
  });

  describe("given a skill is gated off for the user by a feature flag", () => {
    /** @scenario The warm and the turn's probe carry the same disabled skills */
    it("warms and probes a worker with that skill disabled", async () => {
      const { deps, mocks } = makeDeps({
        skillGates: { resolveDisabled: vi.fn(async () => ["dashboard-widgets"]) },
      });
      const service = LangyTurnWarmService.create(deps);

      await service.warmConversationWorker(warmInput());

      const probeArgs = mocks.probe.mock.calls[0]![0];
      const warmArgs = mocks.warm.mock.calls[0]![0];
      expect(probeArgs.disabledSkillIds).toContain("dashboard-widgets");
      expect(langyWorkerCredentialsSchema.parse(warmArgs.credentials).disabledSkillIds).toEqual(
        probeArgs.disabledSkillIds,
      );
    });

    it("sends no disabled skills when no skill is gated off", async () => {
      const { deps, mocks } = makeDeps();
      const service = LangyTurnWarmService.create(deps);

      await service.warmConversationWorker(warmInput());

      expect(mocks.probe.mock.calls[0]![0].disabledSkillIds).toBeUndefined();
    });
  });

  describe("given a matching worker is already live", () => {
    /** @scenario A warm that finds a live matching worker mints nothing */
    it("mints no key and dispatches no warm", async () => {
      const { deps, mocks } = makeDeps();
      mocks.probe.mockResolvedValue(true);
      const service = LangyTurnWarmService.create(deps);

      const result = await service.warmConversationWorker(warmInput());

      expect(result).toEqual({ conversationId: "conv-warm", warmed: true });
      expect(mocks.mintSessionKey).not.toHaveBeenCalled();
      expect(mocks.warm).not.toHaveBeenCalled();
    });
  });

  describe("given the user has reached the daily GitHub PR cap", () => {
    /** @scenario The warm carries the same GitHub capability the turn would */
    it("probes and warms without the GitHub token, without spending a permit", async () => {
      const { deps, mocks } = makeDeps();
      mocks.getOrProvision.mockResolvedValue({
        organizationId: "org-1",
        llmVirtualKey: "vk",
        langwatchEndpoint: "http://lw",
        gatewayBaseUrl: "http://gw",
        githubToken: "gh-token",
        githubLogin: "octo",
      });
      mocks.checkPermit.mockResolvedValue({ allowed: false, resetAt: 0 });
      const service = LangyTurnWarmService.create(deps);

      await service.warmConversationWorker(warmInput());

      const probeArgs = mocks.probe.mock.calls[0]![0];
      expect(probeArgs.hasGithubAuth).toBe(false);
      const warmArgs = mocks.warm.mock.calls[0]![0] as {
        credentials: { githubToken?: string; githubLogin?: string };
      };
      expect(warmArgs.credentials.githubToken).toBeUndefined();
      expect(warmArgs.credentials.githubLogin).toBeUndefined();
    });

    it("keeps the token when the cap is not reached", async () => {
      const { deps, mocks } = makeDeps();
      mocks.getOrProvision.mockResolvedValue({
        organizationId: "org-1",
        llmVirtualKey: "vk",
        langwatchEndpoint: "http://lw",
        gatewayBaseUrl: "http://gw",
        githubToken: "gh-token",
      });
      const service = LangyTurnWarmService.create(deps);

      await service.warmConversationWorker(warmInput());

      const probeArgs = mocks.probe.mock.calls[0]![0];
      expect(probeArgs.hasGithubAuth).toBe(true);
    });
  });

  describe("given minting refuses because no Langy scope applies", () => {
    /** @scenario A user whose role cannot carry Langy scope sees nothing */
    it("swallows the scope refusal and reports it warmed nothing", async () => {
      const { deps, mocks } = makeDeps();
      mocks.mintSessionKey.mockRejectedValue(new LangySessionKeyScopeError("no scope"));
      const service = LangyTurnWarmService.create(deps);

      const result = await service.warmConversationWorker(warmInput());

      expect(result).toEqual({ conversationId: "conv-warm", warmed: false });
      expect(mocks.warm).not.toHaveBeenCalled();
    });
  });

  describe("given the project is an aggregate", () => {
    it("skips the warm and writes no conversation", async () => {
      const { deps, mocks } = makeDeps({ projects: projectsOfKind("aggregate") });
      const service = LangyTurnWarmService.create(deps);

      const result = await service.warmConversationWorker(warmInput());

      expect(result).toEqual({ conversationId: null, warmed: false });
      expect(mocks.ensureConversation).not.toHaveBeenCalled();
      expect(mocks.warm).not.toHaveBeenCalled();
    });

    it("logs the aggregate refusal at debug, not as a warning", async () => {
      logger.debug.mockClear();
      logger.warn.mockClear();
      const { deps } = makeDeps({ projects: projectsOfKind("aggregate") });

      await LangyTurnWarmService.create(deps).warmConversationWorker(warmInput());

      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith(
        expect.objectContaining({ code: "aggregate_project_is_read_only" }),
        expect.any(String),
      );
    });
  });

  describe("given the credential surface cannot be resolved", () => {
    /** @scenario A warm that fails outright degrades to a cold start */
    it("returns warmed nothing instead of throwing", async () => {
      const { deps, mocks } = makeDeps();
      mocks.getOrProvision.mockRejectedValue(new Error("provision down"));
      const service = LangyTurnWarmService.create(deps);

      const result = await service.warmConversationWorker(warmInput());

      expect(result).toEqual({ conversationId: null, warmed: false });
      expect(mocks.mintSessionKey).not.toHaveBeenCalled();
      expect(mocks.warm).not.toHaveBeenCalled();
    });

    it("skips the warm when no model is configured", async () => {
      const { deps } = makeDeps({
        models: {
          resolve: vi.fn(async () => {
            throw new LangyModelNotConfiguredError();
          }),
        },
      });
      const service = LangyTurnWarmService.create(deps);

      const result = await service.warmConversationWorker(warmInput());

      expect(result.warmed).toBe(false);
    });
  });

  describe("given a conversation id that cannot be adopted", () => {
    /** @scenario A conversation id that cannot be adopted never warms */
    it("warms nothing and reports no failure", async () => {
      const { deps, mocks } = makeDeps();
      mocks.ensureConversation.mockRejectedValue(
        new LangyConversationIdUnadoptableError("bad id!", "invalid_shape"),
      );
      const service = LangyTurnWarmService.create(deps);

      const result = await service.warmConversationWorker(
        warmInput({ requestedConversationId: "bad id!" }),
      );

      expect(result).toEqual({ conversationId: null, warmed: false });
      expect(mocks.warm).not.toHaveBeenCalled();
    });

    it("adopts an unknown but well-shaped id, mirroring the first message", async () => {
      const { deps, mocks } = makeDeps();
      mocks.ensureConversation.mockResolvedValue({
        id: "conv-external",
        isNew: true,
      });
      const service = LangyTurnWarmService.create(deps);

      await service.warmConversationWorker(warmInput({ requestedConversationId: "conv-external" }));

      expect(mocks.ensureConversation).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: "conv-external",
          adoptUnknownId: true,
        }),
      );
    });
  });

  describe("given the picked model is outside the project's allowlist", () => {
    it("warms nothing rather than booting a worker the turn would reject", async () => {
      const { deps, mocks } = makeDeps();
      mocks.getModelsAllowed.mockResolvedValue(["openai/other-model"]);
      const service = LangyTurnWarmService.create(deps);

      const result = await service.warmConversationWorker(
        warmInput({ modelOverride: "openai/gpt-5-mini" }),
      );

      expect(result.warmed).toBe(false);
      expect(mocks.mintSessionKey).not.toHaveBeenCalled();
      expect(mocks.warm).not.toHaveBeenCalled();
    });
  });

  describe("given a new private conversation", () => {
    it("names the person's key role on the probe and on the worker's credentials", async () => {
      const { deps, mocks } = makeDeps();
      const service = LangyTurnWarmService.create(deps);

      await service.warmConversationWorker(warmInput());

      expect(mocks.probe).toHaveBeenCalledWith(
        expect.objectContaining({ langwatchKeyRole: "person" }),
      );
      const warmArgs = mocks.warm.mock.calls[0]![0];
      expect(langyWorkerCredentialsSchema.parse(warmArgs.credentials)).toMatchObject({
        langwatchApiKey: "sk-lw-warm",
        langwatchKeyRole: "person",
      });
    });
  });

  describe("given a team conversation a team member opens", () => {
    /** @scenario "A team turn never runs on a worker started with a person's key" */
    it("warms nothing, so no worker of the team conversation holds the person's key", async () => {
      const { deps, mocks } = makeDeps({
        conversations: {
          ensureConversation: vi.fn(async () => ({
            id: "conv-team",
            isNew: false,
            visibility: "team" as const,
          })),
          findByIdVisible: vi.fn(async () =>
            conversationDetail({ id: "conv-team", visibility: "team" }),
          ),
        },
      });
      const service = LangyTurnWarmService.create(deps);

      const result = await service.warmConversationWorker(
        warmInput({ requestedConversationId: "conv-team" }),
      );

      expect(result).toEqual({ conversationId: "conv-team", warmed: false });
      expect(mocks.probe).not.toHaveBeenCalled();
      expect(mocks.mintSessionKey).not.toHaveBeenCalled();
      expect(mocks.warm).not.toHaveBeenCalled();
    });
  });
});
