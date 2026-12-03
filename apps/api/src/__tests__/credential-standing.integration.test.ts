/**
 * @vitest-environment node
 * Authz, api-key, gateway and model-provider installed as the api installs them over the test
 * Postgres, every credential refusal asked of authz's own standing record (ADR-210).
 */
import { createHmac, randomBytes } from "node:crypto";

import { API_KEY_PREFIX, ApiKeyApi } from "@langwatch/api-key-contract";
import type { RestIdentity } from "@langwatch/api/hosting";
import { RestHost } from "@langwatch/api/rest";
import { AuthzApi } from "@langwatch/authz-contract";
import { parseProcessConfig } from "@langwatch/config";
import { EventSourcing } from "@langwatch/eventing";
import { GatewayApi } from "@langwatch/gateway-contract";
import { generate } from "@langwatch/ksuid";
import { ModelProviderApi } from "@langwatch/model-provider-contract";
import { ModuleApiToken, type TokenIdentity } from "@langwatch/module";
import { createLogger } from "@langwatch/observability";
import { OrganizationApi } from "@langwatch/organization-contract";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  PrismaShutdownService,
  PrismaTenancyGuardService,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { bootInstalledProcess, processConfig } from "@langwatch/process";
import { aesEncryption, memoryStores, type StoresMemberSource } from "@langwatch/process-stores";
import { gatewayInternalSignatureHeaders } from "@langwatch/process/gateway-internal-signature";
import { testPeer, type TestPeer } from "@langwatch/process/testing";
import { ProjectApi, type TraceDestinationProject } from "@langwatch/project-contract";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { memoryRedisDouble } from "@langwatch/test-harness/client-doubles/redis";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { processModules } from "../process-modules.generated.ts";

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const prismaConfig = databaseUrl
  ? PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] })
  : null;
/** The modules' connection, behind the tenancy guard the api runs every query through. */
const modulesConnection = prismaConfig
  ? PrismaConnectionService.create({
      logger: createLogger("credential-standing-modules"),
      guard: PrismaTenancyGuardService.create(),
    }).connect(prismaConfig)
  : null;
/** The suite's own connection, for the rows it seeds, reads back and removes. */
const suiteConnection = prismaConfig
  ? PrismaConnectionService.create({
      logger: createLogger("credential-standing-suite"),
      guard: new AllowTestQueries(),
    }).connect(prismaConfig)
  : null;
const prisma = suiteConnection?.client as PrismaClient;

const ns = generate("test").toString().toLowerCase();
const synthetic = () => randomBytes(32).toString("hex");
/** Synthetic deployment settings made fresh per run: nothing here is read from `.env`. */
const ENVIRONMENT = {
  NODE_ENV: "test",
  BASE_HOST: "http://langwatch.test",
  API_KEY_PEPPER: synthetic(),
  LW_GATEWAY_INTERNAL_SECRET: synthetic(),
  LW_GATEWAY_JWT_SECRET: synthetic(),
  LW_VIRTUAL_KEY_PEPPER: synthetic(),
} as const;
const resolver = SecretsResolver.over(SecretsChain.start({ environment: ENVIRONMENT }).withEnv());
const ENCRYPTION_KEY = randomBytes(32);

const BOOTED = new Set(["authz", "api-key", "gateway", "model-provider"]);
const installed = processModules.filter((module) => BOOTED.has(module.name));

const people = {
  alice: `usr-alice-${ns}`,
  bob: `usr-bob-${ns}`,
  grace: `usr-grace-${ns}`,
  heidi: `usr-heidi-${ns}`,
  dana: `usr-dana-${ns}`,
  erin: `usr-erin-${ns}`,
  frank: `usr-frank-${ns}`,
  ivan: `usr-ivan-${ns}`,
  judy: `usr-judy-${ns}`,
  karl: `usr-karl-${ns}`,
  liam: `usr-liam-${ns}`,
};
const STANDING_ORG = `org-standing-${ns}`;
const SUSPENDED_ORG = `org-suspended-${ns}`;
const TEAM_ID = `team-standing-${ns}`;
const PROJECT_ID = `project-standing-${ns}`;

let destination: TraceDestinationProject;

/** The reads this suite answers for the peers it does not boot; every other call throws by name. */
function configuredPeers(): ReadonlyMap<TokenIdentity, TestPeer> {
  const organizations = createApiFixture<OrganizationApi>(
    {
      getBillingProfile: async ({ organizationId }) => ({
        id: organizationId,
        name: organizationId,
        billingCustomerId: null,
      }),
    },
    "OrganizationApi",
  );
  const projects = createApiFixture<ProjectApi>(
    {
      resolveTraceDestination: async ({ projectScopeIds }) =>
        projectScopeIds.includes(destination.id)
          ? { outcome: "resolved", project: destination }
          : { outcome: "unknown" },
      findTraceDestination: async (projectId) =>
        projectId === destination.id ? destination : null,
      findIdByLegacyApiKey: async () => null,
    },
    "ProjectApi",
  );

  return new Map<TokenIdentity, TestPeer>([
    [OrganizationApi, testPeer({ token: OrganizationApi, instance: organizations })],
    [ProjectApi, testPeer({ token: ProjectApi, instance: projects })],
  ]);
}

/** Every peer the booted modules demand or bind and the suite does not boot, as a fixture. */
function peerDoubles(): TestPeer[] {
  const configured = configuredPeers();
  const demanded = new Set(
    installed.flatMap((module) => [
      ...Object.values(module.dependencies),
      ...Object.values(module.transportDependencies),
      ...Object.values(module.channelRegistry?.definitions.live.binds ?? {}),
    ]),
  );

  return [...demanded].flatMap((token) => {
    if (!(token instanceof ModuleApiToken) || BOOTED.has(token.name)) return [];
    const fixture = createApiFixture<object>({}, `${token.name} peer`);

    return [configured.get(token) ?? testPeer<object>({ token, instance: fixture })];
  });
}

/** The live tier over the test database; the memory stores answer every other name. */
function liveStores(): StoresMemberSource {
  const memory = memoryStores();
  const clients: Readonly<Record<string, unknown>> = {
    logger: createTestLogger().logger,
    prisma: modulesConnection?.client,
    // Empty per boot, so a phase never reads the 5 s answer cache's earlier verdict (ADR-210).
    redis: memoryRedisDouble(),
    encryption: aesEncryption(ENCRYPTION_KEY),
    clickhouse: createApiFixture<object>({}, "clickhouse (no ClickHouse in this suite)"),
    eventing: new EventSourcing({
      enabled: false,
      participation: "produce",
      processManagerMode: "producer-only",
    }),
  };

  return {
    tier: "live",
    order: [...memory.order, ...Object.keys(clients)],
    read: (name) => (Object.hasOwn(clients, name) ? clients[name] : memory.read(name)),
  };
}

/** Every door closed but the ones a booted module binds itself, as the gateway binds its own. */
function restHost(): RestHost {
  const refuse = (): never => {
    throw new Error("this suite asks the gateway's internal routes only");
  };
  const closed: RestIdentity = {
    authenticate: refuse,
    identify: refuse,
    identifyOptional: refuse,
    authorize: refuse,
    authorizePlatform: refuse,
  };

  return RestHost.create({
    authz: restTestAuthorization().forRequest(),
    identities: {
      project: closed,
      organization: closed,
      api_key: closed,
      instance_admin: closed,
      browser: closed,
    },
    bearers: () => closed,
    audit: { record: async () => {} },
    idempotency: refuse,
    rateLimiter: { check: refuse },
    entitlements: { holds: refuse },
  });
}

/** The four modules, installed as the api installs them, with their routes on one REST host. */
async function bootStanding() {
  let rest: RestHost | undefined;
  const runtime = await bootInstalledProcess({
    role: "api",
    modules: installed.map((module) => ({ ...module, tier: "live" as const })),
    config: parseProcessConfig({
      owners: processConfig(installed, "api"),
      environment: ENVIRONMENT,
    }),
    stores: liveStores(),
    secrets: (owner, declared) => resolver.scopeTo(owner, declared),
    peers: peerDoubles(),
    surface: () => {
      rest = restHost();
      return { hosts: { rest, trpc: { mount: () => undefined } }, serve: () => undefined };
    },
  });
  if (!rest) throw new Error("the modules booted without a REST host");

  return { runtime, rest };
}

type Booted = Awaited<ReturnType<typeof bootStanding>>;

async function withBoot<Result>(use: (running: Booted) => Promise<Result>): Promise<Result> {
  const running = await bootStanding();
  try {
    return await use(running);
  } finally {
    await running.runtime.stop();
  }
}

/** A key row as a create leaves it, with the lineage the scenario names written directly. */
async function seedKey({
  label,
  userId = null,
  createdByUserId = null,
  lineageUserId = null,
  lineageApiKeyId = null,
}: {
  label: string;
  userId?: string | null;
  createdByUserId?: string | null;
  lineageUserId?: string | null;
  lineageApiKeyId?: string | null;
}) {
  const lookupId = randomBytes(8).toString("hex");
  const secret = randomBytes(24).toString("hex");
  const apiKey = await prisma.apiKey.create({
    data: {
      id: `key-${label}-${ns}`,
      name: `${label} ${ns}`,
      lookupId,
      hashedSecret: createHmac("sha256", ENVIRONMENT.API_KEY_PEPPER).update(secret).digest("hex"),
      permissionMode: "all",
      userId,
      createdByUserId,
      lineageUserId,
      lineageApiKeyId,
      organizationId: STANDING_ORG,
    },
  });

  return { id: apiKey.id, token: `${API_KEY_PREFIX}${lookupId}_${secret}` };
}

/** What the organisation key door is told: the key's id, or why it was refused. */
async function resolveKey({ runtime }: Booted, token: string): Promise<string> {
  const answered = await runtime.service(ApiKeyApi).resolveOrganizationToken({ token });
  return answered.ok ? answered.resolved.apiKeyId : answered.reason;
}

const resolveKeyAnswer = z.object({
  key_id: z.string().optional(),
  error: z.object({ code: z.string() }).optional(),
});

/** One resolve-key call signed as the Go data plane signs it, through the gateway's own door. */
async function resolveVirtualKey({ rest }: Booted, secret: string) {
  const path = "/api/internal/gateway/resolve-key";
  const body = JSON.stringify({ key_presented: secret });
  const signature = gatewayInternalSignatureHeaders({
    secret: ENVIRONMENT.LW_GATEWAY_INTERNAL_SECRET,
    method: "POST",
    path,
    body,
    nowMs: Date.now(),
  });
  const response = await rest.app.fetch(
    new Request(`http://langwatch.test${path}`, {
      method: "POST",
      body,
      headers: { "Content-Type": "application/json", ...signature },
    }),
  );
  const answer = resolveKeyAnswer.parse(await response.json());

  return { status: response.status, keyId: answer.key_id, code: answer.error?.code };
}

function recordDeactivated(userId: string) {
  const at = new Date();
  return prisma.authzUserStanding.create({
    data: { userId, deactivatedAt: at, standingChangedAt: at },
  });
}

describe.skipIf(!databaseUrl)("given the credential modules installed over Postgres", () => {
  beforeAll(async () => {
    for (const [name, id] of Object.entries(people)) {
      await prisma.user.create({ data: { id, name, email: `${name}-${ns}@example.com` } });
    }
    for (const id of [STANDING_ORG, SUSPENDED_ORG]) {
      await prisma.organization.create({ data: { id, name: id, slug: `--test-${id}` } });
    }
    const standingMembers = [
      people.alice,
      people.bob,
      people.grace,
      people.heidi,
      people.dana,
      people.ivan,
      people.judy,
      people.karl,
      people.liam,
    ];
    for (const userId of standingMembers) {
      await prisma.organizationUser.create({
        data: { userId, organizationId: STANDING_ORG, role: "ADMIN" },
      });
    }
    await prisma.organizationUser.create({
      data: { userId: people.erin, organizationId: SUSPENDED_ORG, role: "ADMIN" },
    });
    await prisma.organizationUser.create({
      data: {
        userId: people.frank,
        organizationId: SUSPENDED_ORG,
        role: "MEMBER",
        disabledAt: new Date(),
      },
    });
    await recordDeactivated(people.erin);
    await prisma.team.create({
      data: { id: TEAM_ID, name: TEAM_ID, slug: `--test-${TEAM_ID}`, organizationId: STANDING_ORG },
    });
    const project = await prisma.project.create({
      data: {
        id: PROJECT_ID,
        name: PROJECT_ID,
        slug: `--test-${PROJECT_ID}`,
        apiKey: `--test-key-${ns}`,
        teamId: TEAM_ID,
        language: "python",
        framework: "openai",
      },
    });
    destination = { id: project.id, teamId: TEAM_ID, archivedAt: null, kind: project.kind };
  }, 60_000);

  afterAll(async () => {
    const organizationId = { in: [STANDING_ORG, SUSPENDED_ORG] };
    try {
      await prisma.authzUserStanding.deleteMany({
        where: { userId: { in: Object.values(people) } },
      });
      await prisma.gatewayChangeEvent.deleteMany({ where: { organizationId } });
      await prisma.auditLog.deleteMany({ where: { organizationId } });
      await prisma.virtualKeyScope.deleteMany({ where: { virtualKey: { organizationId } } });
      await prisma.virtualKey.deleteMany({ where: { organizationId } });
      await prisma.modelProviderScope.deleteMany({ where: { modelProvider: { organizationId } } });
      await prisma.modelProvider.deleteMany({ where: { organizationId } });
      await prisma.grant.deleteMany({ where: { organizationId } });
      await prisma.roleBinding.deleteMany({ where: { organizationId } });
      await prisma.apiKey.deleteMany({ where: { organizationId } });
      await prisma.project.deleteMany({ where: { id: PROJECT_ID } });
      await prisma.team.deleteMany({ where: { id: TEAM_ID } });
      await prisma.organizationUser.deleteMany({ where: { organizationId } });
      await prisma.organization.deleteMany({ where: { id: organizationId } });
      await prisma.user.deleteMany({ where: { id: { in: Object.values(people) } } });
    } finally {
      const shutdown = PrismaShutdownService.create();
      if (suiteConnection) await shutdown.shutdown(suiteConnection);
      if (modulesConnection) await shutdown.shutdown(modulesConnection);
    }
  }, 60_000);

  describe("given API keys descending from people in standing", () => {
    describe("when those people are deactivated, erased or disabled", () => {
      /** @scenario "A key stops when the person it descends from loses standing" */
      /** @scenario "A deactivated, erased or disabled person is out of standing" */
      /** @scenario "A key whose person is in standing keeps working" */
      it("stops every key descending from them and keeps another person's key", async () => {
        const personal = await seedKey({
          label: "alice-personal",
          userId: people.alice,
          createdByUserId: people.alice,
          lineageUserId: people.alice,
        });
        const service = await seedKey({
          label: "alice-service",
          createdByUserId: people.alice,
          lineageUserId: people.alice,
        });
        const chained = await seedKey({
          label: "alice-chained",
          lineageUserId: people.alice,
          lineageApiKeyId: service.id,
        });
        const erased = await seedKey({ label: "grace-service", lineageUserId: people.grace });
        const disabled = await seedKey({ label: "heidi-service", lineageUserId: people.heidi });
        const bystander = await seedKey({ label: "bob-service", lineageUserId: people.bob });
        const keys = [personal, service, chained, erased, disabled, bystander];
        const resolveAll = (running: Booted) =>
          Promise.all(keys.map((key) => resolveKey(running, key.token)));

        const before = await withBoot(resolveAll);
        await recordDeactivated(people.alice);
        const at = new Date();
        await prisma.authzUserStanding.create({
          data: { userId: people.grace, erasedAt: at, standingChangedAt: at },
        });
        await prisma.organizationUser.update({
          where: { userId_organizationId: { userId: people.heidi, organizationId: STANDING_ORG } },
          data: { disabledAt: at },
        });
        const { after, standing } = await withBoot(async (running) => ({
          after: await resolveAll(running),
          standing: await running.runtime
            .service(AuthzApi)
            .getStanding({ organizationId: STANDING_ORG, userId: people.alice }),
        }));

        expect(before).toEqual(keys.map((key) => key.id));
        expect(standing).toEqual({ person: false, organization: true });
        expect(after).toEqual([
          "unusable_credential",
          "unusable_credential",
          "unusable_credential",
          "unusable_credential",
          "unusable_credential",
          bystander.id,
        ]);
      }, 60_000);
    });
  });

  describe("given a key written before lineage, owned by a person", () => {
    describe("when its owner is deactivated", () => {
      /** @scenario "A key with no lineage keeps today's behaviour" */
      it("stops the key, its owner standing in for its person", async () => {
        const older = await seedKey({ label: "ivan-older", userId: people.ivan });

        const before = await withBoot((running) => resolveKey(running, older.token));
        await recordDeactivated(people.ivan);
        const after = await withBoot((running) => resolveKey(running, older.token));

        expect(before).toBe(older.id);
        expect(after).toBe("unusable_credential");
      }, 60_000);
    });
  });

  describe("given an organisation where every member is deactivated or disabled", () => {
    let running: Booted;

    beforeAll(async () => {
      running = await bootStanding();
    }, 60_000);

    afterAll(async () => {
      await running?.runtime.stop();
    });

    describe("when anyone creates an API key there", () => {
      /** @scenario "An organisation where nobody stands is suspended" */
      /** @scenario "A suspended organisation creates no API key by any route" */
      it("refuses it as organization_suspended and writes no key", async () => {
        const answered = await running.runtime
          .service(AuthzApi)
          .getStanding({ organizationId: SUSPENDED_ORG, userId: null });
        const created = running.runtime.service(ApiKeyApi).create({
          name: `refused-${ns}`,
          organizationId: SUSPENDED_ORG,
          userId: null,
          createdByUserId: people.erin,
          bindings: [{ scopeType: "ORGANIZATION", scopeId: SUSPENDED_ORG, role: "ADMIN" }],
        });

        await expect(created).rejects.toMatchObject({ code: "organization_suspended" });
        expect(answered.organization).toBe(false);
        expect(await prisma.apiKey.count({ where: { organizationId: SUSPENDED_ORG } })).toBe(0);
      }, 30_000);
    });

    describe("when anyone creates a virtual key there", () => {
      /** @scenario "A suspended organisation creates no virtual key by any route" */
      it("refuses it as organization_suspended and writes no virtual key", async () => {
        const created = running.runtime.service(GatewayApi).createVirtualKey({
          organizationId: SUSPENDED_ORG,
          name: `refused-${ns}`,
          scopes: [{ scopeType: "ORGANIZATION", scopeId: SUSPENDED_ORG }],
          actorUserId: people.erin,
          requestedBy: { apiKeyId: null, userId: people.erin },
        });

        await expect(created).rejects.toMatchObject({ code: "organization_suspended" });
        expect(await prisma.virtualKey.count({ where: { organizationId: SUSPENDED_ORG } })).toBe(0);
      }, 30_000);
    });

    describe("when anyone creates a model provider there", () => {
      /** @scenario "A suspended organisation creates no model provider by any route" */
      it("refuses it as organization_suspended and writes no model provider", async () => {
        const created = running.runtime.service(ModelProviderApi).upsertUnattributed({
          organizationId: SUSPENDED_ORG,
          provider: "openai",
          enabled: false,
          scopes: [{ scopeType: "ORGANIZATION", scopeId: SUSPENDED_ORG }],
          requestedBy: { apiKeyId: null, userId: null },
        });

        await expect(created).rejects.toMatchObject({ code: "organization_suspended" });
        expect(await prisma.modelProvider.count({ where: { organizationId: SUSPENDED_ORG } })).toBe(
          0,
        );
      }, 30_000);
    });
  });

  describe("given a virtual key made through a service key whose person stands", () => {
    describe("when that person is deactivated", () => {
      /** @scenario "A virtual key made through an API key records that key and its person" */
      /** @scenario "A virtual key stops when the person it descends from loses standing" */
      it("records the lineage, then resolve-key refuses it as virtual_key_disabled", async () => {
        const serviceKey = await seedKey({
          label: "dana-service",
          createdByUserId: people.dana,
          lineageUserId: people.dana,
        });
        const { minted, before } = await withBoot(async (running) => {
          const created = await running.runtime.service(GatewayApi).createVirtualKey({
            organizationId: STANDING_ORG,
            name: `through-a-key-${ns}`,
            scopes: [{ scopeType: "PROJECT", scopeId: PROJECT_ID }],
            actorUserId: `svc_${serviceKey.id}`,
            requestedBy: { apiKeyId: serviceKey.id, userId: null },
          });
          return { minted: created, before: await resolveVirtualKey(running, created.secret) };
        });
        const row = await prisma.virtualKey.findUniqueOrThrow({
          where: { id: minted.virtualKey.id },
        });
        await recordDeactivated(people.dana);
        const after = await withBoot((running) => resolveVirtualKey(running, minted.secret));

        expect(row).toMatchObject({ lineageUserId: people.dana, lineageApiKeyId: serviceKey.id });
        expect(before).toMatchObject({ status: 200, keyId: minted.virtualKey.id });
        expect(after).toMatchObject({ status: 403, code: "virtual_key_disabled" });
      }, 60_000);
    });
  });

  describe("given a service key whose person stands", () => {
    describe("when it creates a model provider", () => {
      /** @scenario "A model provider made through an API key records that key and its person" */
      it("records the key and its person on the stored provider", async () => {
        const serviceKey = await seedKey({
          label: "liam-service",
          createdByUserId: people.liam,
          lineageUserId: people.liam,
        });
        const saved = await withBoot((running) =>
          running.runtime.service(ModelProviderApi).upsertUnattributed({
            organizationId: STANDING_ORG,
            provider: "openai",
            enabled: false,
            scopes: [{ scopeType: "ORGANIZATION", scopeId: STANDING_ORG }],
            requestedBy: { apiKeyId: serviceKey.id, userId: null },
          }),
        );

        expect(
          await prisma.modelProvider.findUniqueOrThrow({ where: { id: saved.id } }),
        ).toMatchObject({ lineageUserId: people.liam, lineageApiKeyId: serviceKey.id });
      }, 60_000);
    });
  });

  describe("given virtual keys whose stored lineage differs from a create today", () => {
    /** A key minted through the gateway, its lineage then set as an older row holds it. */
    async function mintStored(
      running: Booted,
      {
        principalUserId,
        lineageUserId,
      }: { principalUserId: string | null; lineageUserId: string | null },
    ) {
      const created = await running.runtime.service(GatewayApi).createVirtualKey({
        organizationId: STANDING_ORG,
        name: `stored-${randomBytes(4).toString("hex")}-${ns}`,
        scopes: [{ scopeType: "PROJECT", scopeId: PROJECT_ID }],
        principalUserId,
        actorUserId: people.bob,
        ...(principalUserId === null ? { purpose: "LANGY" as const } : {}),
      });
      await prisma.virtualKey.update({
        where: { id: created.virtualKey.id },
        data: { lineageUserId, lineageApiKeyId: null },
      });
      return created.secret;
    }

    describe("when the lineage person or the principal of one is deactivated", () => {
      /** @scenario "A virtual key answers to its lineage person over its principal" */
      /** @scenario "A virtual key written before lineage answers to its principal" */
      /** @scenario "A virtual key with no person keeps resolving" */
      it("follows the lineage person, then the principal, and keeps a key with nobody", async () => {
        const keys = await withBoot(async (running) => ({
          lineageJudy: await mintStored(running, {
            principalUserId: people.bob,
            lineageUserId: people.judy,
          }),
          principalJudy: await mintStored(running, {
            principalUserId: people.judy,
            lineageUserId: people.bob,
          }),
          beforeLineage: await mintStored(running, {
            principalUserId: people.karl,
            lineageUserId: null,
          }),
          nobody: await mintStored(running, { principalUserId: null, lineageUserId: null }),
        }));
        const resolveAll = (running: Booted) =>
          Promise.all(Object.values(keys).map((secret) => resolveVirtualKey(running, secret)));

        const before = await withBoot(resolveAll);
        await recordDeactivated(people.judy);
        await recordDeactivated(people.karl);
        const after = await withBoot(resolveAll);

        expect(before.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
        expect(after.map(({ status, code }) => ({ status, code }))).toEqual([
          { status: 403, code: "virtual_key_disabled" },
          { status: 200, code: undefined },
          { status: 403, code: "virtual_key_disabled" },
          { status: 200, code: undefined },
        ]);
      }, 60_000);
    });
  });
});
