/**
 * @vitest-environment node
 * Organization, authz, api-key, project and gateway over the test Postgres, as the api installs
 * them: a removal one module writes is what the others ask about (ADR-210).
 */
import { createHmac, randomBytes } from "node:crypto";

import { API_KEY_PREFIX, ApiKeyApi } from "@langwatch/api-key-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import { parseProcessConfig } from "@langwatch/config";
import { EventSourcing } from "@langwatch/eventing";
import { GatewayApi } from "@langwatch/gateway-contract";
import { generate } from "@langwatch/ksuid";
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
import {
  aesEncryption,
  memoryStores,
  type RateLimiter,
  type StoresMemberSource,
} from "@langwatch/process-stores";
import { testPeer, type TestPeer } from "@langwatch/process/testing";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { memoryRedisDouble } from "@langwatch/test-harness/client-doubles/redis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { processModules } from "../process-modules.generated.ts";

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

/** The tenancy guard the api runs, plus one step a test queues before a model's next create. */
class InterleavingGuard extends PrismaQueryGuard {
  #queued: Readonly<{ model: string; step: () => Promise<void> }> | null = null;

  constructor(private readonly tenancy: PrismaQueryGuard) {
    super();
  }

  beforeNextCreate(queued: Readonly<{ model: string; step: () => Promise<void> }>): void {
    this.#queued = queued;
  }

  async execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    const queued = this.#queued;
    if (queued && context.model === queued.model && context.action === "create") {
      this.#queued = null;
      await queued.step();
    }
    return this.tenancy.execute(context, next);
  }
}

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const prismaConfig = databaseUrl
  ? PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] })
  : null;
const interleaving = new InterleavingGuard(PrismaTenancyGuardService.create());
/** The modules' connection, behind the tenancy guard the api runs every query through. */
const modulesConnection = prismaConfig
  ? PrismaConnectionService.create({
      logger: createLogger("credential-standing-removal-modules"),
      guard: interleaving,
    }).connect(prismaConfig)
  : null;
/** The suite's own connection, for the rows it seeds, reads back and removes. */
const suiteConnection = prismaConfig
  ? PrismaConnectionService.create({
      logger: createLogger("credential-standing-removal-suite"),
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

const BOOTED = new Set(["organization", "authz", "api-key", "project", "gateway"]);
const installed = processModules.filter((module) => BOOTED.has(module.name));

const people = {
  alice: `usr-alice-${ns}`,
  bob: `usr-bob-${ns}`,
  carol: `usr-carol-${ns}`,
  dave: `usr-dave-${ns}`,
};
const REMOVAL_ORG = `org-removal-${ns}`;
const EMPTIED_ORG = `org-emptied-${ns}`;
const RECHECK_ORG = `org-recheck-${ns}`;
const ORGANIZATIONS = [REMOVAL_ORG, EMPTIED_ORG, RECHECK_ORG];
const EMPTIED_TEAM = `team-emptied-${ns}`;
const RECHECK_TEAM = `team-recheck-${ns}`;
const RECHECK_PROJECT = `project-recheck-${ns}`;
const DIRECTORY = { type: "system", name: "scim" } as const;

/** Every peer the booted modules demand or bind and the suite does not boot, as a fixture. */
function peerDoubles(): TestPeer[] {
  const demanded = new Set(
    installed.flatMap((module) => [
      ...Object.values(module.dependencies),
      ...Object.values(module.transportDependencies),
      ...Object.values(module.channelRegistry?.definitions.live.binds ?? {}),
    ]),
  );

  return [...demanded].flatMap((token: TokenIdentity) => {
    if (!(token instanceof ModuleApiToken) || BOOTED.has(token.name)) return [];
    const fixture = createApiFixture<object>({}, `${token.name} peer`);

    return [testPeer<object>({ token, instance: fixture })];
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
    rateLimiter: createApiFixture<RateLimiter>({}, "not asked: no Playground run"),
    clickhouse: createApiFixture<object>({}, "clickhouse (no ClickHouse in this suite)"),
    eventing: new EventSourcing({
      enabled: false,
      participation: "produce",
      processManagerMode: "producer-only",
    }),
    eventReadSeat: createApiFixture<object>({}, "eventReadSeat (no event log in this suite)"),
  };

  return {
    tier: "live",
    order: [...memory.order, ...Object.keys(clients)],
    read: (name) => (Object.hasOwn(clients, name) ? clients[name] : memory.read(name)),
  };
}

/** The five modules, installed as the api installs them. */
async function bootModules() {
  return bootInstalledProcess({
    role: "api",
    modules: installed.map((module) => ({ ...module, tier: "live" as const })),
    config: parseProcessConfig({
      owners: processConfig(installed, "api"),
      environment: ENVIRONMENT,
    }),
    stores: liveStores(),
    secrets: (owner, declared) => resolver.scopeTo(owner, declared),
    peers: peerDoubles(),
  });
}

type Runtime = Awaited<ReturnType<typeof bootModules>>;

/** One boot per phase, so no phase reads the 5 s answer cache's earlier verdict (ADR-210). */
async function withBoot<Result>(use: (runtime: Runtime) => Promise<Result>): Promise<Result> {
  const runtime = await bootModules();
  try {
    return await use(runtime);
  } finally {
    await runtime.stop();
  }
}

/** What `POST /api/projects` hands the api-key module: its own provisioning, not a peer's. */
type ProjectProvisioning = Readonly<{
  provisionProject(
    input: Readonly<{
      organizationId: string;
      userId: string | null;
      callerApiKeyId: string;
      teamId: string;
      name: string;
      language: string;
      framework: string;
    }>,
  ): Promise<unknown>;
}>;

function servesProvisioning(app: object): app is ProjectProvisioning {
  return typeof Reflect.get(app, "provisionProject") === "function";
}

function provisioningOf(runtime: Runtime): ProjectProvisioning {
  const app = runtime.service(ApiKeyApi);
  if (!servesProvisioning(app)) throw new Error("the api-key module serves no provisioning");
  return app;
}

/** A key row as a create leaves it, with the lineage the scenario names. */
async function seedKey({
  label,
  organizationId,
  lineageUserId = null,
}: {
  label: string;
  organizationId: string;
  lineageUserId?: string | null;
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
      createdByUserId: lineageUserId,
      lineageUserId,
      organizationId,
    },
  });

  return { id: apiKey.id, token: `${API_KEY_PREFIX}${lookupId}_${secret}` };
}

/** A member as admission leaves one: the membership row and their grant in the organisation. */
async function seedMember({
  userId,
  organizationId,
  role,
}: {
  userId: string;
  organizationId: string;
  role: "ADMIN" | "MEMBER";
}) {
  await prisma.organizationUser.create({ data: { userId, organizationId, role } });
  await prisma.grant.create({
    data: {
      id: `grant-${userId}-${organizationId}`,
      organizationId,
      principalType: "USER",
      principalId: userId,
      roleKey: role,
      source: "admission",
      scopeType: "ORGANIZATION",
      scopeId: organizationId,
      occurredAt: new Date(),
    },
  });
}

/** What the organisation key door is told: the key's id, or why it was refused. */
async function resolveKey(runtime: Runtime, token: string): Promise<string> {
  const answered = await runtime.service(ApiKeyApi).resolveOrganizationToken({ token });
  return answered.ok ? answered.resolved.apiKeyId : answered.reason;
}

describe.skipIf(!databaseUrl)("given the credential modules installed over Postgres", () => {
  let runtime: Runtime;

  beforeAll(async () => {
    for (const [name, id] of Object.entries(people)) {
      await prisma.user.create({ data: { id, name, email: `${name}-${ns}@example.com` } });
    }
    for (const id of ORGANIZATIONS) {
      await prisma.organization.create({ data: { id, name: id, slug: `--test-${id}` } });
    }
    await seedMember({ userId: people.alice, organizationId: REMOVAL_ORG, role: "ADMIN" });
    await seedMember({ userId: people.bob, organizationId: REMOVAL_ORG, role: "MEMBER" });
    await seedMember({ userId: people.carol, organizationId: EMPTIED_ORG, role: "ADMIN" });
    await seedMember({ userId: people.dave, organizationId: RECHECK_ORG, role: "ADMIN" });
    for (const [id, organizationId] of [
      [EMPTIED_TEAM, EMPTIED_ORG],
      [RECHECK_TEAM, RECHECK_ORG],
    ] as const) {
      await prisma.team.create({ data: { id, name: id, slug: `--test-${id}`, organizationId } });
    }
    await prisma.project.create({
      data: {
        id: RECHECK_PROJECT,
        name: RECHECK_PROJECT,
        slug: `--test-${RECHECK_PROJECT}`,
        apiKey: `--test-key-${ns}`,
        teamId: RECHECK_TEAM,
        language: "python",
        framework: "openai",
      },
    });
    runtime = await bootModules();
  }, 60_000);

  afterAll(async () => {
    const organizationId = { in: ORGANIZATIONS };
    try {
      await runtime?.stop();
      await prisma.gatewayChangeEvent.deleteMany({ where: { organizationId } });
      await prisma.auditLog.deleteMany({ where: { organizationId } });
      await prisma.virtualKeyScope.deleteMany({ where: { virtualKey: { organizationId } } });
      await prisma.virtualKey.deleteMany({ where: { organizationId } });
      await prisma.grant.deleteMany({ where: { organizationId } });
      await prisma.roleBinding.deleteMany({ where: { organizationId } });
      await prisma.apiKey.deleteMany({ where: { organizationId } });
      await prisma.project.deleteMany({ where: { teamId: { in: [EMPTIED_TEAM, RECHECK_TEAM] } } });
      await prisma.team.deleteMany({ where: { organizationId } });
      await prisma.organizationUser.deleteMany({ where: { organizationId } });
      await prisma.organization.deleteMany({ where: { id: organizationId } });
      await prisma.user.deleteMany({ where: { id: { in: Object.values(people) } } });
    } finally {
      const shutdown = PrismaShutdownService.create();
      if (suiteConnection) await shutdown.shutdown(suiteConnection);
      if (modulesConnection) await shutdown.shutdown(modulesConnection);
    }
  }, 60_000);

  describe("given a member's key and an administrator's key in one organisation", () => {
    describe("when an administrator removes the member through organization", () => {
      /** @scenario "A person removed from the organisation is out of standing there" */
      it("refuses the member's key and keeps the administrator's", async () => {
        const bobs = await seedKey({
          label: "bob",
          organizationId: REMOVAL_ORG,
          lineageUserId: people.bob,
        });
        const alices = await seedKey({
          label: "alice",
          organizationId: REMOVAL_ORG,
          lineageUserId: people.alice,
        });
        const resolveBoth = (booted: Runtime) =>
          Promise.all([resolveKey(booted, bobs.token), resolveKey(booted, alices.token)]);

        const before = await withBoot(resolveBoth);
        await runtime
          .service(OrganizationApi)
          .deleteMember({ organizationId: REMOVAL_ORG, userId: people.bob }, { id: people.alice });
        const after = await withBoot(resolveBoth);

        expect(before).toEqual([bobs.id, alices.id]);
        expect(after).toEqual(["unusable_credential", alices.id]);
        expect(
          await runtime
            .service(AuthzApi)
            .getStanding({ organizationId: REMOVAL_ORG, userId: people.bob }),
        ).toEqual({ person: false, organization: true });
      }, 60_000);
    });
  });

  describe("given an organisation whose only member the directory removed", () => {
    describe("when a key with no lineage provisions a project there", () => {
      /** @scenario "An organisation whose members were all removed is suspended" */
      /** @scenario "A project provisioned in a suspended organisation is not written" */
      it("refuses it as organization_suspended and writes no project", async () => {
        const older = await seedKey({ label: "older-service", organizationId: EMPTIED_ORG });
        await runtime.service(AuthzApi).offboard({
          actor: DIRECTORY,
          userId: people.carol,
          organizationId: EMPTIED_ORG,
        });

        const standing = await runtime
          .service(AuthzApi)
          .getStanding({ organizationId: EMPTIED_ORG, userId: null });
        const provisioned = provisioningOf(runtime).provisionProject({
          organizationId: EMPTIED_ORG,
          userId: null,
          callerApiKeyId: older.id,
          teamId: EMPTIED_TEAM,
          name: `refused-${ns}`,
          language: "python",
          framework: "openai",
        });

        await expect(provisioned).rejects.toMatchObject({ code: "organization_suspended" });
        expect(standing.organization).toBe(false);
        expect(await prisma.project.count({ where: { teamId: EMPTIED_TEAM } })).toBe(0);
      }, 30_000);
    });
  });

  describe("given a virtual key create that passed its first standing check", () => {
    describe("when the organisation's only member is removed before the write commits", () => {
      /** @scenario "A virtual key create asks the organisation again inside its write" */
      it("refuses it as organization_suspended and writes no virtual key", async () => {
        let removed = false;
        interleaving.beforeNextCreate({
          model: "VirtualKey",
          step: async () => {
            await runtime.service(AuthzApi).offboard({
              actor: DIRECTORY,
              userId: people.dave,
              organizationId: RECHECK_ORG,
            });
            removed = true;
          },
        });

        const created = runtime.service(GatewayApi).createVirtualKey({
          organizationId: RECHECK_ORG,
          name: `recheck-${ns}`,
          scopes: [{ scopeType: "PROJECT", scopeId: RECHECK_PROJECT }],
          actorUserId: people.dave,
          requestedBy: { apiKeyId: null, userId: people.dave },
        });

        await expect(created).rejects.toMatchObject({ code: "organization_suspended" });
        expect(removed).toBe(true);
        expect(await prisma.virtualKey.count({ where: { organizationId: RECHECK_ORG } })).toBe(0);
      }, 30_000);
    });
  });
});
