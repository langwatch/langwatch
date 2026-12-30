import { EventEmitter } from "node:events";

/**
 * `LangyModule.startConversationTurn` — every turn is counted against the
 * project's tier-effective window before it dispatches; an over-limit caller
 * never reaches the engine.
 * @vitest-environment node
 */
import type { AgentApi } from "@langwatch/agent-contract";
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import { AuthzGrantNotConfirmedError, type AuthzApi } from "@langwatch/authz-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { DatasetApi } from "@langwatch/dataset-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import {
  EventSourcing,
  EventStoreProducerOnly,
  type EventSourcedQueueDefinition,
  type EventSourcedQueueProcessor,
} from "@langwatch/eventing";
import type { ExperimentApi } from "@langwatch/experiment-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { GithubApi } from "@langwatch/github-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import type { OnboardingApi } from "@langwatch/onboarding-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { resolveRequestBound } from "@langwatch/plans";
import type { PresenceApi } from "@langwatch/presence-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { PromptApi } from "@langwatch/prompt-contract";
import type { ScenarioApi } from "@langwatch/scenario-contract";
import type { SecretApi } from "@langwatch/secret-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import type { StoredObjectApi } from "@langwatch/stored-object-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it, vi } from "vitest";

import { MemoryLangyChannels } from "../../channels/memory/memory.langy.channels.ts";
import { MemoryLangyRepositories } from "../../repositories/memory/memory.langy.repositories.ts";
import { LangyModule } from "../langy.app.ts";

/** No handle is ever resolved through it in these tests. */
const noSecrets = new ScopedSecrets(async (_handle, build) => build(undefined));

const TIER_PLAN_TYPE: Record<string, string> = {
  "org-free": "FREE",
  "org-enterprise": "ENTERPRISE",
};

/** A real fixed window: each key counts its own checks, refused past the allowance named. */
function recordingEventing(): EventSourcing {
  const factory = (
    _definition: EventSourcedQueueDefinition<Record<string, unknown>>,
  ): EventSourcedQueueProcessor<Record<string, unknown>> => ({
    async send() {},
    async sendBatch() {},
    async waitUntilReady() {},
    async close() {},
  });
  return new EventSourcing({
    enabled: true,
    eventStore: EventStoreProducerOnly.create({ processName: "langwatch-test" }),
    queueFactory: factory,
    consumersEnabled: false,
    executionTarget: "api",
    processManagerMode: "producer-only",
  });
}

function fakePresence(): PresenceApi {
  return {
    isEnabledForProject: () => Promise.resolve(true),
    update: () => Promise.resolve(),
    leave: () => Promise.resolve(),
    list: () => Promise.resolve([]),
    publishProjectEvent: () => Promise.resolve(),
    broadcastCursor: () => Promise.resolve(),
    events: async function* () {},
    cursors: async function* () {},
    readHints: async function* () {},
    upgradeReadHints: async function* () {},
    getTenantEmitter: () => new EventEmitter(),
    cleanupTenantEmitter: () => void 0,
  };
}

async function harness() {
  const app = await LangyModule.create({
    dependencies: {
      presence: fakePresence(),
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
      users: createApiFixture<UserApi>({
        findById: async ({ id }) => ({
          id,
          name: "Riley",
          email: "riley@example.test",
          emailVerified: true,
          image: null,
          pendingSsoSetup: false,
          createdAt: new Date(0),
          updatedAt: new Date(0),
          lastLoginAt: null,
          deactivatedAt: null,
        }),
      }),
      github: createApiFixture<GithubApi>(),
      gateway: createApiFixture<GatewayApi>(),
      secrets: createApiFixture<SecretApi>(),
      experiments: createApiFixture<ExperimentApi>(),
      agents: createApiFixture<AgentApi>(),
      prompts: createApiFixture<PromptApi>(),
      datasets: createApiFixture<DatasetApi>(),
      workflows: createApiFixture<WorkflowApi>(),
      monitors: createApiFixture<MonitorApi>(),
      evaluators: createApiFixture<EvaluatorApi>(),
      scenarios: createApiFixture<ScenarioApi>(),
      modelProviders: createApiFixture<ModelProviderApi>(),
      apiKeys: createApiFixture<ApiKeyApi>(),
      authz: createApiFixture<AuthzApi>(),
      organizations: createApiFixture<OrganizationApi>(),
      projects: createApiFixture<ProjectApi>({
        getOrganizationId: async (projectId) =>
          projectId === "project-enterprise" ? "org-enterprise" : "org-free",
        findIdentity: async (id) => ({
          id,
          name: "Shop",
          slug: "shop",
          teamId: "team-1",
          organizationId: id === "project-enterprise" ? "org-enterprise" : "org-free",
          isPersonal: false,
          ownerUserId: null,
          kind: "application",
        }),
      }),
      plans: createApiFixture<EntitlementApi>({
        requestBound: ({ key, organizationId }) =>
          Promise.resolve(resolveRequestBound(key, TIER_PLAN_TYPE[organizationId] ?? "FREE")),
      }),
      onboarding: createApiFixture<OnboardingApi>(),
      notifications: createApiFixture<NotificationService>(),
      retention: createApiFixture<DataRetentionApi>(),
      storedObjects: createApiFixture<StoredObjectApi>(),
    },
    config: {
      agentUrl: undefined,
      workerCallbackUrl: undefined,
      workerGatewayUrl: undefined,
      mirrorProjectId: undefined,
      gatewayInternalUrl: undefined,
      gatewayPublicUrl: undefined,
      gatewayLegacyUrl: undefined,
      publicBaseUrl: undefined,
    },
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: noSecrets,
    repositories: MemoryLangyRepositories.create(),
    channels: MemoryLangyChannels.create(),
  });
  app.connectConversationCommands(
    recordingEventing().register(app.conversationPipeline({ participation: "produce" })).commands,
  );

  const dispatched = vi
    .spyOn(app.langyService, "startConversationTurn")
    .mockResolvedValue({ conversationId: "conversation_1", turnId: "turn_1" });

  const startTurn = (projectId: string) =>
    app.startConversationTurn({
      projectId,
      idempotencyKey: `turn-${projectId}-${dispatched.mock.calls.length}`,
      session: { user: { id: "user_1" } },
      requestedConversationId: null,
      messages: [{ role: "user", parts: [] }],
      isRetry: false,
      turnContext: {},
    });

  /** The turn as the service below takes it: counted once claimed, then prepared. */
  const unattendedPrepared = vi.fn();
  const unattendedDispatched = vi
    .spyOn(app.langyService, "startUnattendedTurn")
    .mockImplementation(async (input) => {
      await input.unattended.countTurn();
      unattendedPrepared();
      return { conversationId: "conversation_run", turnId: "turn_run" };
    });

  const startUnattendedTurn = (
    projectId: string,
    { isExemptFromRateLimit }: { isExemptFromRateLimit?: boolean } = {},
  ) =>
    app.startUnattendedTurn({
      projectId,
      userId: "user_1",
      idempotencyKey: `run-${projectId}-${unattendedDispatched.mock.calls.length}`,
      text: "Read the board.",
      title: "Daily insights - Costs - 2026-10-09",
      ...(isExemptFromRateLimit === undefined ? {} : { isExemptFromRateLimit }),
    });

  return { startTurn, dispatched, startUnattendedTurn, unattendedDispatched, unattendedPrepared };
}

const FREE_TURNS_PER_MINUTE = resolveRequestBound("langyTurnsPerMinute", "FREE");
const FREE_UNATTENDED_TURNS_PER_MINUTE = resolveRequestBound(
  "langyUnattendedTurnsPerMinute",
  "FREE",
);

describe("LangyModule.startConversationTurn", () => {
  describe("given a free-tier project under its turn ceiling", () => {
    it("dispatches every turn", async () => {
      const { startTurn, dispatched } = await harness();

      for (let index = 0; index < FREE_TURNS_PER_MINUTE; index++) {
        await expect(startTurn("project-free")).resolves.toEqual({
          conversationId: "conversation_1",
          turnId: "turn_1",
        });
      }
      expect(dispatched).toHaveBeenCalledTimes(FREE_TURNS_PER_MINUTE);
    });
  });

  describe("given a free-tier project at its turn ceiling", () => {
    it("refuses the next turn 429 and never dispatches it", async () => {
      const { startTurn, dispatched } = await harness();
      for (let index = 0; index < FREE_TURNS_PER_MINUTE; index++) {
        await startTurn("project-free");
      }
      dispatched.mockClear();

      const refusal = await startTurn("project-free").catch((error: unknown) => error);

      expect(refusal).toMatchObject({
        code: "langy_turns_rate_limited",
        httpStatus: 429,
        retryable: true,
        fault: "customer",
        meta: { retryAfterSeconds: 60 },
      });
      expect(dispatched).not.toHaveBeenCalled();
    });
  });

  describe("given an enterprise project past the free turn ceiling", () => {
    it("dispatches the turn: the ceiling is tier-resolved, not static", async () => {
      const { startTurn, dispatched } = await harness();
      for (let index = 0; index < FREE_TURNS_PER_MINUTE; index++) {
        await startTurn("project-enterprise");
      }

      await expect(startTurn("project-enterprise")).resolves.toEqual({
        conversationId: "conversation_1",
        turnId: "turn_1",
      });
      expect(dispatched).toHaveBeenCalledTimes(FREE_TURNS_PER_MINUTE + 1);
    });
  });
});

describe("LangyModule.startUnattendedTurn", () => {
  describe("given a project whose unattended turns reached their window", () => {
    /** @scenario "Unattended turns are counted apart from chat turns" */
    it("refuses the next unattended turn while a chat turn in the project still starts", async () => {
      const { startTurn, dispatched, startUnattendedTurn, unattendedPrepared } = await harness();
      for (let index = 0; index < FREE_UNATTENDED_TURNS_PER_MINUTE; index++) {
        await expect(startUnattendedTurn("project-free")).resolves.toEqual({
          conversationId: "conversation_run",
          turnId: "turn_run",
        });
      }
      unattendedPrepared.mockClear();

      const refusal = await startUnattendedTurn("project-free").catch((error: unknown) => error);

      expect(refusal).toMatchObject({ code: "langy_turns_rate_limited", httpStatus: 429 });
      // The count refuses the turn where it is claimed: nothing past it is prepared.
      expect(unattendedPrepared).not.toHaveBeenCalled();
      await expect(startTurn("project-free")).resolves.toEqual({
        conversationId: "conversation_1",
        turnId: "turn_1",
      });
      expect(dispatched).toHaveBeenCalledOnce();
    });
  });

  describe("given a turn below the module refused while its held key's grant lands", () => {
    /** @scenario "A held key's refusal reaches the caller with the pace it asked for" */
    it("passes the refusal through to the caller with the pace it carries", async () => {
      const { startUnattendedTurn, unattendedDispatched } = await harness();
      unattendedDispatched.mockImplementationOnce(async (input) => {
        await input.unattended.countTurn();
        throw new AuthzGrantNotConfirmedError({ retryable: true, retryAfterMs: 40_000 });
      });

      await expect(startUnattendedTurn("project-free")).rejects.toMatchObject({
        code: "authz_grant_not_confirmed",
        retryable: true,
        retryAfterMs: 40_000,
        meta: { retryAfterMs: 40_000 },
      });
    });
  });

  describe("given a project whose unattended turns reached their window", () => {
    describe("when its caller marks a turn as not counted", () => {
      /** @scenario "A caller can start an unattended turn outside the window" */
      it("starts it, and the window counts nothing for it", async () => {
        const { startUnattendedTurn } = await harness();
        const exempt = () => startUnattendedTurn("project-free", { isExemptFromRateLimit: true });
        // Uncounted turns first: the whole window is still there for counted ones after them.
        for (let index = 0; index <= FREE_UNATTENDED_TURNS_PER_MINUTE; index++) {
          await expect(exempt()).resolves.toMatchObject({ turnId: "turn_run" });
        }
        for (let index = 0; index < FREE_UNATTENDED_TURNS_PER_MINUTE; index++) {
          await expect(startUnattendedTurn("project-free")).resolves.toMatchObject({
            turnId: "turn_run",
          });
        }

        await expect(startUnattendedTurn("project-free")).rejects.toMatchObject({
          code: "langy_turns_rate_limited",
        });
        await expect(exempt()).resolves.toMatchObject({ turnId: "turn_run" });
      });
    });
  });

  describe("given a project whose chat turns reached their window", () => {
    it("still starts an unattended turn", async () => {
      const { startTurn, startUnattendedTurn } = await harness();
      for (let index = 0; index < FREE_TURNS_PER_MINUTE; index++) {
        await startTurn("project-free");
      }

      await expect(startUnattendedTurn("project-free")).resolves.toEqual({
        conversationId: "conversation_run",
        turnId: "turn_run",
      });
    });
  });
});
