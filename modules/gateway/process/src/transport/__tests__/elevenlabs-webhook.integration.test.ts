/**
 * @vitest-environment node
 * Real Postgres: webhook and reconciler are the two paths to billing a brokered call.
 * Spec: specs/ai-gateway/realtime-sessions.feature
 */
import { createHmac } from "crypto";

import {
  bindMiddlewareContext,
  createRestRuntime,
  type MountableRestApp,
} from "@langwatch/api/rest";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import {
  ModelProviderNotFoundError,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { createApp } from "@langwatch/process";
import { type RateLimiter, resolvedSecrets } from "@langwatch/process-stores";
import type { ProjectApi } from "@langwatch/project-contract";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { memoryRedisDouble } from "@langwatch/test-harness/client-doubles/redis";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import type { TraceApi } from "@langwatch/trace-contract";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { ErasedTraces } from "../../__tests__/support/erased-traces.fixture.ts";
import type { GatewayModule } from "../../app/gateway.app.ts";
import type { ConfirmSpendCommandData } from "../../eventing/gateway-spend-commands.process.ts";
import {
  type GatewaySpendConfirmation,
  GatewayRealtimeSessionService,
  type GatewayRealtimeSessionCollaborators,
} from "../../features/realtime-session/services/gateway-realtime-session.service.ts";
import { GatewayErasedSpendService } from "../../features/spend/services/gateway-erased-spend.service.ts";
import { ModelCatalogGatewaySpendRatingService } from "../../features/spend/services/model-catalog-gateway-spend-rating.service.ts";
import { gatewayProcessModule } from "../../gateway.module.ts";
import { PrismaGatewayRealtimeSessionRepository } from "../../repositories/prisma/prisma.gateway-realtime-session.repository.ts";
import { ELEVENLABS_WEBHOOK_SECRET_KEY } from "../../services/gateway-elevenlabs-credential.service.ts";
import { elevenLabsSignature, elevenLabsWebhookRest } from "../elevenlabs-webhook.rest.ts";

const realtimeSessions = GatewayRealtimeSessionService.create();
class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("langwatch:gateway:test:elevenlabs-webhook"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

function database(): PrismaClient {
  const client = connection?.client;
  if (!client) throw new Error("This integration test needs DATABASE_URL");

  return client;
}

function refuseUnsuppliedStore(name: string): never {
  throw new Error(`This integration test supplies no "${name}" store`);
}

/** Recorded so a confirmation can be asserted without the whole spend spine. */
const sentConfirmations: unknown[] = [];

class RecordingSpendConfirmation implements GatewaySpendConfirmation {
  async confirmSpend(data: ConfirmSpendCommandData): Promise<void> {
    sentConfirmations.push(data);
  }
}

/**
 * Model-provider's decrypted-keys read. The row below stores its key map as
 * plain JSON, so this answers what the cipher would have undone.
 */
const modelProviders = createApiFixture<ModelProviderApi>({
  getCustomKeys: async ({ modelProviderId }) => {
    const row = await database().modelProvider.findUnique({ where: { id: modelProviderId } });
    if (!row) throw new ModelProviderNotFoundError();
    return {
      id: row.id,
      provider: row.provider,
      organizationId: row.organizationId,
      customKeys: typeof row.customKeys === "string" ? JSON.parse(row.customKeys) : {},
    };
  },
});

/** A closing session reads its project's team and records one span; neither is asserted here. */
const projects = createApiFixture<ProjectApi>({ findTraceDestination: async () => null });
const traces = createApiFixture<TraceApi>({ recordSpan: async () => {} });

let sessions: GatewayRealtimeSessionCollaborators | undefined;

function sessionCollaborators(): GatewayRealtimeSessionCollaborators {
  const collaborators = sessions;
  if (!collaborators) throw new Error("The realtime session collaborators are not ready");

  return collaborators;
}

const suffix = nanoid(8);
const ORG_ID = `org-wh-${suffix}`;
const TEAM_ID = `team-wh-${suffix}`;
const PROJECT_ID = `project-wh-${suffix}`;
const USER_ID = `user-wh-${suffix}`;
const PROVIDER_ID = `mp-wh-${suffix}`;
const WEBHOOK_SECRET = "wsec_integration";

let webhookApp: MountableRestApp | undefined;

function peer(name: string): never {
  return new Proxy(
    {},
    {
      get(_target, property) {
        throw new Error(`The ${name} peer was called for "${String(property)}".`);
      },
    },
  ) as never;
}

async function mountWebhook(): Promise<MountableRestApp> {
  sessions = {
    sessions: PrismaGatewayRealtimeSessionRepository.create({ database: database() }),
    spendRating: ModelCatalogGatewaySpendRatingService.create(),
    spendConfirmation: new RecordingSpendConfirmation(),
    erasedSpend: GatewayErasedSpendService.create({ traces: new ErasedTraces().api }),
    spanIngestion: { ingestNormalizedSpan: async () => {} },
  };
  // The gateway resolves its secrets through the process chain; an empty one leaves each unset.
  const stores: Readonly<Record<string, unknown>> = {
    prisma: database(),
    clickhouse: peer("analytical store"),
    redis: memoryRedisDouble(),
    rateLimiter: createApiFixture<RateLimiter>({}, "not asked: no Playground run"),
  };
  const secretsChain = SecretsResolver.over(SecretsChain.start({ environment: {} }));
  const runtime = await createApp({
    role: "api",
    secrets: (owner, declared) => secretsChain.scopeTo(owner, declared),
  })
    .withModules([gatewayProcessModule])
    .withConfig({
      gateway: {
        foldCacheTtlSeconds: 300,
        spendSettlementGraceMs: undefined,
        internalUrl: undefined,
        controlPlaneUrl: undefined,
        publicBaseUrl: "http://langwatch.test",
        baseUrl: undefined,
        publicUrl: undefined,
        isSaas: false,
        nodeEnvironment: void 0,
        allowLoopbackVoiceProviders: false,
        blockLocalHttpCalls: false,
        allowedProxyHosts: [],
        configSealingPublicKey: undefined,
        internalStrict: false,
        modelsOrgRpm: 0,
      },
    })
    // The live tier, over only the stores supplied here: real Postgres, no ClickHouse.
    .withStores({
      tier: "live",
      order: Object.keys(stores),
      read: (name) => (Object.hasOwn(stores, name) ? stores[name] : refuseUnsuppliedStore(name)),
    })
    .withSecrets(resolvedSecrets({}))
    .withEncryption({ encrypt: (value: string) => value, decrypt: (value: string) => value })
    .provide({
      webhook: peer("webhook"),
      entitlement: peer("entitlement"),
      authz: peer("authz"),
      project: projects,
      evaluator: peer("evaluator"),
      evaluation: peer("evaluation"),
      monitor: peer("monitor"),
      organization: peer("organization"),
      "feature-flag": peer("feature flag"),
      "model-provider": modelProviders,
      trace: traces,
      secret: peer("secret"),
      "api-key": peer("api key"),
      licensing: peer("licensing"),
      "instant-eval-judge": peer("instant eval judge"),
      "data-privacy": peer("data privacy"),
      billing: peer("billing"),
      "data-retention": createApiFixture<DataRetentionApi>({
        getResolvedForProject: async () => ({ traces: 91, scenarios: 91, experiments: 91 }),
      }),
    })
    .boot();
  // The runtime hands out the API reference; it forwards every method of the installed
  // GatewayModule, so the spend pipeline's producer hook is reachable the way eventing reaches it.
  const gateway = runtime.module(gatewayProcessModule).provided as GatewayApi &
    Pick<GatewayModule, "connectSpend">;
  gateway.connectSpend({
    confirmSpend: {
      send: async (payload: unknown) => {
        sentConfirmations.push(payload);
      },
      sendBatch: async () => {},
      close: async () => {},
      waitUntilReady: async () => {},
    },
  });
  const rest = createRestRuntime({
    authorization: restTestAuthorization(),
    identity: {
      authenticate: () => {
        throw new Error("The public webhook must not authenticate a project credential");
      },
    },
  });

  return rest.mount(elevenLabsWebhookRest.router(), {
    app: () => gateway,
    onError: (error, c) =>
      c.json(
        { error: { type: "internal_error", code: "internal_error", message: String(error) } },
        500,
      ),
    middlewareContext: [
      bindMiddlewareContext(elevenLabsSignature, (request) => ({
        signature: request.headers.get("elevenlabs-signature") ?? undefined,
      })),
    ],
  });
}

/** An open, correlated session for one conversation id. Returns its id. */
async function openSession(label: string, conversationId: string) {
  const vkId = `vk-${label}-${nanoid(6)}`;
  await database().virtualKey.create({
    data: {
      id: vkId,
      organizationId: ORG_ID,
      name: vkId,
      hashedSecret: `hash-${vkId}`,
      displayPrefix: "vk-lw-xxxxxxx",
      createdById: USER_ID,
      traceProjectId: PROJECT_ID,
      config: { realtime: { maxOpenSessions: null } },
      scopes: { create: [{ scopeType: "PROJECT", scopeId: PROJECT_ID }] },
    },
  });
  const sessionId = `sess-${label}-${nanoid(6)}`;
  await realtimeSessions.reserveRealtimeSession({
    sessionId,
    projectId: PROJECT_ID,
    organizationId: ORG_ID,
    virtualKeyId: vkId,
    modelProviderId: PROVIDER_ID,
    vendor: "elevenlabs",
    model: "convai",
    collaborators: sessionCollaborators(),
  });
  await realtimeSessions.correlateRealtimeSession({
    sessionId,
    projectId: PROJECT_ID,
    vendorConversationId: conversationId,
    collaborators: sessionCollaborators(),
  });
  return sessionId;
}

/** A correctly signed delivery to the webhook route for our provider row. */
async function deliver(payload: unknown): Promise<Response> {
  const body = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  const mac = createHmac("sha256", WEBHOOK_SECRET).update(`${ts}.${body}`).digest("hex");
  const app = webhookApp;
  if (!app) throw new Error("The canonical webhook mount is not ready");

  return app.request(`/api/elevenlabs/webhook/${PROVIDER_ID}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "elevenlabs-signature": `t=${ts},v0=${mac}`,
    },
    body,
  });
}

async function statusOf(sessionId: string): Promise<string | undefined> {
  return (await database().gatewayRealtimeSession.findUnique({ where: { id: sessionId } }))?.status;
}

describe.skipIf(!databaseUrl)("given an ElevenLabs credential with a stored webhook secret", () => {
  beforeAll(async () => {
    webhookApp = await mountWebhook();
    await database().organization.create({
      data: { id: ORG_ID, name: `Org ${suffix}`, slug: ORG_ID },
    });
    await database().team.create({
      data: {
        id: TEAM_ID,
        name: `Team ${suffix}`,
        slug: TEAM_ID,
        organizationId: ORG_ID,
      },
    });
    await database().project.create({
      data: {
        id: PROJECT_ID,
        name: PROJECT_ID,
        slug: PROJECT_ID,
        teamId: TEAM_ID,
        language: "en",
        framework: "openai",
        apiKey: `key-${PROJECT_ID}`,
      },
    });
    await database().user.create({
      data: { id: USER_ID, email: `${USER_ID}@acme.test`, name: USER_ID },
    });
    await database().modelProvider.create({
      data: {
        id: PROVIDER_ID,
        organizationId: ORG_ID,
        name: "ElevenLabs",
        provider: "elevenlabs",
        enabled: true,
        customKeys: JSON.stringify({
          ELEVENLABS_API_KEY: "xi-test",
          [ELEVENLABS_WEBHOOK_SECRET_KEY]: WEBHOOK_SECRET,
        }),
        scopes: { create: [{ scopeType: "ORGANIZATION", scopeId: ORG_ID }] },
      },
    });
  });

  afterAll(async () => {
    if (!databaseUrl) return;
    await database().gatewayRealtimeSession.deleteMany({
      where: { organizationId: ORG_ID },
    });
    await database().virtualKey.deleteMany({ where: { organizationId: ORG_ID } });
    await database().modelProvider.deleteMany({
      where: { organizationId: ORG_ID },
    });
    await database().project.deleteMany({ where: { teamId: TEAM_ID } });
    await database().team.deleteMany({ where: { organizationId: ORG_ID } });
    await database().organization.deleteMany({ where: { id: ORG_ID } });
    await database().user.deleteMany({ where: { id: USER_ID } });
    await database().$disconnect();
  });

  beforeEach(async () => {
    await database().gatewayRealtimeSession.deleteMany({
      where: { organizationId: ORG_ID },
    });
    sentConfirmations.length = 0;
  });

  describe("when the delivery is a transcription report carrying a duration", () => {
    /** @scenario "A transcription report confirms the session it names" */
    it("closes the session and confirms its spend", async () => {
      const sessionId = await openSession("dur", "conv_dur");

      const response = await deliver({
        type: "post_call_transcription",
        data: {
          conversation_id: "conv_dur",
          metadata: {
            call_duration_secs: 3,
            cost: 24,
            cost_fiat: 0.004442603806761652,
          },
        },
      });

      expect(response.status).toBe(200);
      expect(sentConfirmations).toHaveLength(1);
      expect(sentConfirmations[0]).toMatchObject({ usage: { audio_ms: 3000 } });
      expect(await statusOf(sessionId)).toBe("CLOSED");
    });
  });

  describe("when the delivery cannot say what the call used", () => {
    /** @scenario "A delivery that cannot say what the call used confirms nothing" */
    // Every case here names the conversation and would have matched the open
    // session. Confirming any of them writes a zero the fold never
    // downgrades, so the session has to stay open and settle as cost-unknown.
    it.each([
      {
        label: "a post_call_audio event, which carries no metadata",
        conversationId: "conv_audio",
        payload: (id: string) => ({
          type: "post_call_audio",
          data: { conversation_id: id, full_audio: "<base64>" },
        }),
      },
      {
        label: "a call_initiation_failure event",
        conversationId: "conv_init",
        payload: (id: string) => ({
          type: "call_initiation_failure",
          data: { conversation_id: id },
        }),
      },
      {
        label: "a payload with no type at all",
        conversationId: "conv_notype",
        payload: (id: string) => ({
          data: { conversation_id: id, metadata: { call_duration_secs: 3 } },
        }),
      },
      {
        label: "a transcription report with no duration",
        conversationId: "conv_nodur",
        payload: (id: string) => ({
          type: "post_call_transcription",
          data: {
            conversation_id: id,
            metadata: { start_time_unix_secs: 1_780_000_000 },
          },
        }),
      },
      {
        label: "a transcription report whose duration rounds to zero",
        conversationId: "conv_zero",
        payload: (id: string) => ({
          type: "post_call_transcription",
          data: { conversation_id: id, metadata: { call_duration_secs: 0.2 } },
        }),
      },
    ])("acknowledges $label and leaves the session open", async ({ conversationId, payload }) => {
      const sessionId = await openSession("skip", conversationId);

      const response = await deliver(payload(conversationId));

      expect(response.status).toBe(200);
      expect(sentConfirmations).toHaveLength(0);
      expect(await statusOf(sessionId)).toBe("OPEN");
    });
  });
});
