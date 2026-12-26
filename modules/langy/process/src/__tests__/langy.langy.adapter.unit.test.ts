import { EventEmitter } from "node:events";

import type { AgentApi } from "@langwatch/agent-contract";
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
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
import type { LangyRelayConnection } from "@langwatch/langy-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import {
  createRecordingMeterProvider,
  type RecordingMeterProvider,
} from "@langwatch/observability/metrics/testing";
import type { OnboardingApi } from "@langwatch/onboarding-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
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

import { LangyModule } from "../app/langy.app.ts";
import { MemoryLangyChannels } from "../channels/memory/memory.langy.channels.ts";
import type { LangyTurnTechnicalMembers } from "../features/turn/services/langy-turn.service.ts";
import type { LangyFeedbackPromptRepository } from "../repositories/langy-feedback-prompt.repository.ts";
import { MemoryLangyRepositories } from "../repositories/memory/memory.langy.repositories.ts";
import type { LangyDatabase } from "../repositories/prisma/langy-database.mapper.ts";
import { PrismaLangyRepositories } from "../repositories/prisma/prisma.langy.repositories.ts";
import { LangyBlockMetricsOtelService } from "../services/langy-block-metrics-otel.service.ts";
import { LangyFinalPartsService } from "../services/langy-final-parts.service.ts";
import type { LangyEventingMembers } from "../services/langy-postgres.service.ts";
import { LangyPostgresService } from "../services/langy-postgres.service.ts";
import type { LangyConversationCommands } from "../services/langy.service.ts";
import { LangyService } from "../services/langy.service.ts";

function commands(): LangyConversationCommands {
  const sent = async () => undefined;
  return {
    createConversation: vi.fn(sent),
    forkConversation: vi.fn(sent),
    recordMessage: vi.fn(sent),
    importMessage: vi.fn(sent),
    acceptAgentTurn: vi.fn(sent),
    initiateToolCall: vi.fn(sent),
    succeedToolCall: vi.fn(sent),
    failToolCall: vi.fn(sent),
    updatePlan: vi.fn(sent),
    failAgentResponse: vi.fn(sent),
    recordAgentResponse: vi.fn(sent),
    archiveConversation: vi.fn(sent),
    updateConversationMetadata: vi.fn(sent),
    recordTurnHandoff: vi.fn(sent),
    consumeTurnHandoff: vi.fn(sent),
    generateConversationTitle: vi.fn(sent),
    requestLocalControl: vi.fn(sent),
    connectLocalWorkspace: vi.fn(sent),
    disconnectLocalWorkspace: vi.fn(sent),
    changeLocalPolicy: vi.fn(sent),
    startUserWait: vi.fn(sent),
    endUserWait: vi.fn(sent),
  };
}

function composition(
  members: Omit<
    LangyTurnTechnicalMembers,
    "tokenBuffer" | "accessStore" | "handoffStore" | "localWork"
  >,
) {
  const rows = MemoryLangyRepositories.create();
  const turns: LangyTurnTechnicalMembers = {
    ...members,
    tokenBuffer: rows.tokenBuffer.open(),
    accessStore: rows.turnAccess,
    handoffStore: rows.turnHandoff,
    localWork: { cancelTurn: async () => undefined },
  };
  return {
    commands: commands(),
    credentials: {
      sessionKeys: { mint: vi.fn(), revokeManaged: vi.fn() },
      teamKeys: { createHeld: vi.fn() },
      teamKeyBindings: { saveKeyBinding: vi.fn() },
      virtualKeys: { provision: vi.fn() },
      github: { enabled: false, findTurnTokens: vi.fn() },
      runtime: {
        workerCallbackUrl: "https://langwatch.test/callback",
        workerGatewayBaseUrl: "https://langwatch.test/gateway",
        mirrorProjectId: undefined,
      },
    },
    turns,
    feedbackPrompts: createApiFixture<LangyFeedbackPromptRepository>(),
    blockMetrics: LangyBlockMetricsOtelService.create(),
    openRelay: () => createApiFixture<LangyRelayConnection>(),
  };
}

describe("LangyPostgresService", () => {
  it("shares the memoized generic stores with every eventing consumer", () => {
    const database: LangyDatabase = undefined!;
    const instance = LangyPostgresService.create({
      repositories: PrismaLangyRepositories.create(database),
    });

    const first: LangyEventingMembers = instance.eventing();
    const second = instance.eventing();

    expect(second).toBe(first);
    expect(second.langyConversationState).toBe(first.langyConversationState);
    expect(second.langyConversationTurnState).toBe(first.langyConversationTurnState);
    expect(second.langyMessageStorage).toBe(first.langyMessageStorage);
    expect(second.langyTurnAdmission).toBe(first.langyTurnAdmission);
  });

  it("builds one service graph from the same private repositories", () => {
    const options = composition({
      models: { resolve: vi.fn() },
      projects: { findById: vi.fn() },
      worker: null,
      permits: {
        check: vi.fn(),
      },
      perDayPrCap: 0,
      sessionKeys: {
        mint: vi.fn(),
        revoke: vi.fn(),
      },
      context: { render: vi.fn(() => null) },
      uiActionSurface: { resolve: vi.fn(async () => true) },
      skillGates: { resolveDisabled: vi.fn(async () => []) },
      metrics: { count: vi.fn() },
    });
    const database: LangyDatabase = undefined!;
    const instance = LangyPostgresService.create({
      repositories: PrismaLangyRepositories.create(database),
    });

    const first = instance.build(options);
    const second = instance.build(options);

    expect(second).toBe(first);
    expect(first).toBeDefined();
  });

  describe("given a deployment that composed a block-metrics collector", () => {
    describe("when a finalized turn's derived card fails to salvage", () => {
      /** @scenario "a finalized turn's block salvage is counted on the published series" */
      it("counts the failed block under the reason the salvage answered with", async () => {
        const metrics: RecordingMeterProvider = createRecordingMeterProvider();
        metrics.install();
        try {
          const instance = LangyPostgresService.create({
            repositories: PrismaLangyRepositories.create(undefined!),
          });
          const service = instance.build({
            ...compositionOptions(),
            blockMetrics: LangyBlockMetricsOtelService.create(),
          });

          await service.ingestAgentTurnResult({
            projectId: "project-1",
            conversationId: "conversation-1",
            turnId: "turn-1",
            status: "completed",
            text: ["before", "```langy-card", "this is not json", "```", "after"].join("\n"),
          });

          expect(metrics.valueOf("langwatch_langy_blocks_total")).toBe(1);
        } finally {
          metrics.uninstall();
        }
      });
    });
  });

  describe("given a turn the watchdog cut after it said and ran something", () => {
    describe("when its failure is ingested", () => {
      /** @scenario "A turn the watchdog stopped keeps what it said and ran" */
      it.each(["turn_timeout", "turn_idle"])(
        "records the failed turn (%s) with the parts it streamed, shaped like a completed turn",
        async (errorCode) => {
          const options = compositionOptions();
          const at = { conversationId: "conversation-1", turnId: "turn-1" };
          const buffer = options.turns.tokenBuffer;
          await buffer.appendChunk({ ...at, text: "Here is the plan." });
          await buffer.appendTool({
            ...at,
            id: "call-1",
            name: "bash",
            phase: "start",
            input: { command: "langwatch trace search" },
          });
          await buffer.appendTool({ ...at, id: "call-1", name: "bash", phase: "end", output: "3" });
          await buffer.appendChunk({ ...at, text: "Three traces match." });
          const service = LangyPostgresService.create({
            repositories: PrismaLangyRepositories.create(undefined!),
          }).build(options);

          await service.ingestAgentTurnResult({
            projectId: "project-1",
            ...at,
            status: "failed",
            errorCode,
          });

          expect(options.commands.failAgentResponse).not.toHaveBeenCalled();
          expect(options.commands.recordAgentResponse).toHaveBeenCalledTimes(1);
          const recorded = vi.mocked(options.commands.recordAgentResponse).mock.calls[0]![0];
          expect(recorded).toMatchObject({ outcome: "failed", turnId: "turn-1" });
          expect(recorded.error).toContain(`langy_${errorCode}`);
          expect(recorded.parts.map((part) => part.type)).toEqual([
            "text",
            "tool-langwatch.trace.search",
            "text",
          ]);
          expect(recorded.parts).toEqual(
            LangyFinalPartsService.create().build({
              text: "Three traces match.",
              toolCalls: [
                {
                  id: "call-1",
                  name: "bash",
                  input: { command: "langwatch trace search" },
                  output: "3",
                },
              ],
              order: [
                { kind: "text", text: "Here is the plan." },
                { kind: "tool", id: "call-1" },
                { kind: "text", text: "Three traces match." },
              ],
            }),
          );
        },
      );
    });
  });

  describe("given a process that built Langy once", () => {
    describe("when a transport asks the application for the capability", () => {
      /** @scenario "transports share one Langy capability" */
      it("hands back the one service the adapter built, not a second graph", async () => {
        const instance = LangyPostgresService.create({
          repositories: PrismaLangyRepositories.create(undefined!),
        });
        const service = instance.build(compositionOptions());

        const app = await createApp();

        expect(app.langyService).toBe(app.langyService);
        expect((await createApp()).langyService).not.toBe(app.langyService);
        expect(instance.build(compositionOptions())).toBe(service);
      });
    });

    describe("when the composition root reads what it received", () => {
      /** @scenario "composition hides persistence" */
      it("receives the contract service, with no repository or database on its surface", () => {
        const instance = LangyPostgresService.create({
          repositories: PrismaLangyRepositories.create(undefined!),
        });

        const service = instance.build(compositionOptions());

        expect(service).toBeInstanceOf(LangyService);
        expect(publicSurfaceOf(service).filter((name) => PERSISTENCE_WORDS.test(name))).toEqual([]);
      });

      /** @scenario "Langy owns its subordinate subjects" */
      it("reaches conversations, turns, messages, credentials and relay frames through the one service", () => {
        const instance = LangyPostgresService.create({
          repositories: PrismaLangyRepositories.create(undefined!),
        });

        const surface = publicSurfaceOf(instance.build(compositionOptions()));

        const capabilityBySubject = {
          conversations: ["getPage", "getById", "forkById", "deleteById"],
          turns: ["startConversationTurn", "stopTurn", "ingestAgentTurnResult"],
          messages: ["recordSystemNotice", "getEventsAfter"],
          credentials: ["findRunToken", "revokeWorkerSessionKey"],
          "relay frames": ["openRelayConnection"],
        };
        for (const [subject, methods] of Object.entries(capabilityBySubject)) {
          expect({ subject, missing: methods.filter((name) => !surface.includes(name)) }).toEqual({
            subject,
            missing: [],
          });
        }
      });

      /** @scenario "application transports use the flat contract" */
      it("publishes every capability as a flat method, naming no subordinate among them", () => {
        const instance = LangyPostgresService.create({
          repositories: PrismaLangyRepositories.create(undefined!),
        });

        const service = instance.build(compositionOptions());
        const surface = publicSurfaceOf(service);

        for (const subordinate of ["conversations", "turns", "messages", "credentials"]) {
          expect(surface).not.toContain(subordinate);
        }
        expect(surface).toContain("getPage");
        expect(surface).toContain("startConversationTurn");
        expect(surface).toContain("ingestAgentTurnResult");
      });
    });
  });
});

const PERSISTENCE_WORDS = /repositor|prisma|database|store$/i;

/**
 * The methods the built service publishes. Instance fields are deliberately
 * skipped: the subordinate repositories are TypeScript-private fields, so what
 * a transport can legitimately call is the prototype surface.
 */
function publicSurfaceOf(service: object): string[] {
  const names = new Set<string>();

  for (
    let current: object | null = Object.getPrototypeOf(service) as object | null;
    current && current !== Object.prototype;
    current = Object.getPrototypeOf(current) as object | null
  ) {
    for (const name of Object.getOwnPropertyNames(current)) {
      if (name !== "constructor" && !name.startsWith("_") && !name.startsWith("#")) {
        names.add(name);
      }
    }
  }

  return [...names];
}

function compositionOptions() {
  return composition({
    models: { resolve: vi.fn() },
    projects: { findById: vi.fn() },
    worker: null,
    permits: { check: vi.fn() },
    perDayPrCap: 0,
    sessionKeys: { mint: vi.fn(), revoke: vi.fn() },
    context: { render: vi.fn(() => null) },
    uiActionSurface: { resolve: vi.fn(async () => true) },
    skillGates: { resolveDisabled: vi.fn(async () => []) },
    metrics: { count: vi.fn() },
  });
}

/** No handle is ever resolved through it in these tests. */
const noSecrets = new ScopedSecrets(async (_handle, build) => build(undefined));

async function createApp(): Promise<LangyModule> {
  const app = await LangyModule.create({
    dependencies: {
      presence: testPresence(),
      featureFlags: createApiFixture<FeatureFlagApi>(),
      users: createApiFixture<UserApi>(),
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
      projects: createApiFixture<ProjectApi>({ getOrganizationId: async () => "org_1" }),
      plans: createApiFixture<EntitlementApi>(),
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
  connectProducer(app);
  return app;
}

/** Registers the pipeline's producer half and hands its senders to the app, as boot does. */
function connectProducer(app: LangyModule): void {
  const registered = producerEventing().register(
    app.conversationPipeline({ participation: "produce" }),
  );
  app.connectConversationCommands(registered.commands);
}

/** The live-edge collaborators the application takes; these suites never use them. */
function testPresence(): PresenceApi {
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

/** Records what a producer enqueued; a producer-only process starts no consumer. */
function recordingQueue() {
  const factory = (
    _definition: EventSourcedQueueDefinition<Record<string, unknown>>,
  ): EventSourcedQueueProcessor<Record<string, unknown>> => ({
    async send() {},
    async sendBatch() {},
    async waitUntilReady() {},
    async close() {},
  });
  return { factory };
}

/**
 * A real, minimal producer-only `EventSourcing`: `EventSourcing` holds
 * private state, so only a real instance satisfies its type.
 */
function producerEventing(): EventSourcing {
  return new EventSourcing({
    enabled: true,
    eventStore: EventStoreProducerOnly.create({ processName: "langwatch-test" }),
    queueFactory: recordingQueue().factory,
    consumersEnabled: false,
    executionTarget: "api",
    processManagerMode: "producer-only",
  });
}
