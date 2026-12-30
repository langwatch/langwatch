/**
 * Shared real-Postgres fixtures for the model-provider integration suites.
 */
import { randomBytes } from "node:crypto";

import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type {
  ModelDefaultScope,
  ModelProvider,
  ModelProviderApiKeyValidation,
  ModelProviderCredentialVerdict,
} from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import {
  ProjectNotFoundError,
  type ProjectApi,
  projectSchema,
  projectWithTeamSchema,
  type PaginatedProjects,
  type ProjectIdentity,
  type ProjectWithTeam,
} from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import {
  ModelProviderCredentialCodec,
  type CustomKeysRead,
} from "../../repositories/model-provider.repository.ts";
import { PrefixedModelProviderIdService } from "../../services/prefixed-model-provider-id.service.ts";
import { ModelProviderCatalog } from "../../services/registry-model-provider-catalog.service.ts";

export const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

export function createTestAuthzApi(getDecision: AuthzApi["getDecision"]): AuthzApi {
  return createApiFixture<AuthzApi>({ getDecision, passesOwnerOnlyRule: async () => true });
}

/** A real Postgres-backed Prisma client, gated the same way as the rest of the suite. */
export function createTestPrismaClient(): PrismaClient {
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("model-provider-integration"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  return connection.client as PrismaClient;
}

export function testNamespace(prefix: string): string {
  return `${prefix}-${randomBytes(5).toString("hex")}`;
}

/** Reads real project + team rows this integration suite created; other reads throw. */
export function createPrismaProjects(prisma: PrismaClient): ProjectApi {
  const findWithTeam = async (id: string): Promise<ProjectWithTeam | null> => {
    const project = await prisma.project.findUnique({
      where: { id },
      include: { team: true },
      omit: {
        legacyApiKeyLastUsedAt: true,
        legacyApiKeyRefusedAt: true,
        legacyApiKeyNoticeClosedAt: true,
        apiKeyHash: true,
      },
    });
    return projectWithTeamSchema.nullable().parse(project);
  };
  return createApiFixture<ProjectApi>(
    {
      findWithTeam,
      getWithTeam: async (id) => {
        const project = await findWithTeam(id);
        if (!project) throw new ProjectNotFoundError();
        return project;
      },
      listByOrganization: async (input): Promise<PaginatedProjects> => {
        const where = {
          team: { organizationId: input.organizationId },
          ...(input.projectIds ? { id: { in: input.projectIds } } : {}),
        };
        const [data, total] = await Promise.all([
          prisma.project.findMany({
            where,
            skip: (input.page - 1) * input.limit,
            take: input.limit,
          }),
          prisma.project.count({ where }),
        ]);
        return {
          data: projectSchema.array().parse(data),
          pagination: { page: input.page, limit: input.limit, total },
        };
      },
      listIdsByOrganization: async (input) => {
        const rows = await prisma.project.findMany({
          where: { team: { organizationId: input.organizationId } },
          select: { id: true },
        });
        return rows.map((row) => row.id);
      },
      listNamesByIds: async (input) => {
        const rows = await prisma.project.findMany({
          where: { id: { in: input.projectIds } },
          include: { team: true },
        });
        return rows.map((row): ProjectIdentity => ({
          id: row.id,
          name: row.name,
          slug: row.slug,
          teamId: row.teamId,
          organizationId: row.team.organizationId,
          isPersonal: row.isPersonal,
          ownerUserId: row.ownerUserId,
          kind: row.kind,
        }));
      },
    },
    "ProjectApi",
  );
}

/** Round-trips credentials as plain JSON — the tests below never assert on ciphertext shape. */
export class IdentityModelProviderCredentialCodec extends ModelProviderCredentialCodec {
  encode(value: Record<string, unknown> | null): unknown {
    return value ? JSON.stringify(value) : null;
  }

  decode(value: unknown): CustomKeysRead {
    if (typeof value === "string") return { state: "read", keys: JSON.parse(value) };
    if (typeof value === "object" && value !== null) {
      return { state: "read", keys: Object.fromEntries(Object.entries(value)) };
    }
    return { state: "absent", keys: {} };
  }
}

export type TenancyFixture = {
  organizationId: string;
  teamId: string;
  projectId: string;
  adminUserId: string;
};

/** Creates an organization + team + project + an org-admin user, all under one namespace. */
export async function createTenancyFixture(
  prisma: PrismaClient,
  ns: string,
): Promise<TenancyFixture> {
  const organization = await prisma.organization.create({
    data: { name: `ACME ${ns}`, slug: `--test-org-${ns}` },
  });
  const team = await prisma.team.create({
    data: { name: `ACME ${ns}`, slug: `--test-team-${ns}`, organizationId: organization.id },
  });
  const project = await prisma.project.create({
    data: {
      name: `ACME Project ${ns}`,
      slug: `--test-proj-${ns}`,
      apiKey: `sk-lw-test-${randomBytes(12).toString("hex")}`,
      teamId: team.id,
      language: "en",
      framework: "test",
    },
  });
  const admin = await prisma.user.create({
    data: { name: `Admin ${ns}`, email: `admin-${ns}@example.com` },
  });
  await prisma.organizationUser.create({
    data: { userId: admin.id, organizationId: organization.id, role: "ADMIN" },
  });
  await prisma.roleBinding.create({
    data: {
      organizationId: organization.id,
      userId: admin.id,
      role: "ADMIN",
      scopeType: "ORGANIZATION",
      scopeId: organization.id,
    },
  });

  return {
    organizationId: organization.id,
    teamId: team.id,
    projectId: project.id,
    adminUserId: admin.id,
  };
}

/**
 * Fills in every field `PrismaModelProviderRepository.create` needs, defaults untouched by the
 * test.
 */
export function buildModelProvider(overrides: {
  organizationId: string;
  provider: string;
  name: string;
  scopes: ModelDefaultScope[];
  customKeys?: Record<string, unknown> | null;
  id?: string;
  enabled?: boolean;
}): ModelProvider {
  const now = new Date();
  return {
    id: overrides.id ?? `mp-${randomBytes(8).toString("hex")}`,
    organizationId: overrides.organizationId,
    provider: overrides.provider,
    name: overrides.name,
    enabled: overrides.enabled ?? true,
    routingHandle: null,
    scopes: overrides.scopes.map((s) => ({ scopeType: s.scopeType, scopeId: s.scopeId })),
    customKeys: overrides.customKeys ?? null,
    customModels: [],
    customEmbeddingsModels: [],
    extraHeaders: [],
    rateLimitRpm: null,
    rateLimitTpm: null,
    rateLimitRpd: null,
    fallbackPriorityGlobal: null,
    providerConfig: null,
    createdAt: now,
    updatedAt: now,
  } as ModelProvider;
}

export const idService = PrefixedModelProviderIdService.create();

/** No-op collaborators the write path calls but these suites never exercise. */
export const noopConnectionRateLimiter = { assertAvailable: async () => {} };
export const noopOnboardingDefaults = { seed: async () => {} };

/** Every organisation stands and no requesting key is known (ADR-210); lineage has a suite. */
export const lineageCollaborators = {
  standing: createApiFixture<AuthzApi>({
    getStanding: async () => ({ person: true, organization: true }),
  }),
  apiKeys: createApiFixture<ApiKeyApi>({ findById: async () => null }),
};

/**
 * A real `ModelProviderCatalog` (routing-handle rules, model metadata, static cost rates
 * all come from the base class) with only the network-touching verdict controllable, so a
 * probe test can assert whether it fired without a real outbound request.
 */
export class TestModelProviderCatalog extends ModelProviderCatalog {
  testConnectionCalls: { provider: string; customKeys: Record<string, unknown> }[] = [];
  private readonly verdict: ModelProviderCredentialVerdict;

  constructor(verdict: ModelProviderCredentialVerdict = { state: "valid" } as never) {
    super();
    this.verdict = verdict;
  }

  systemProviders(): Promise<never[]> {
    return Promise.resolve([]);
  }

  validateApiKey(): Promise<ModelProviderApiKeyValidation> {
    return Promise.resolve({ valid: true } as never);
  }

  testConnection(
    provider: string,
    customKeys: Record<string, unknown>,
  ): Promise<ModelProviderCredentialVerdict> {
    this.testConnectionCalls.push({ provider, customKeys });
    return Promise.resolve(this.verdict);
  }

  assertEndpointAllowed(): Promise<void> {
    return Promise.resolve();
  }

  pickExecutionValue(input: {
    customKeys: Record<string, unknown> | null;
    key: string;
  }): string | null {
    const stored = input.customKeys?.[input.key];
    return typeof stored === "string" && stored.length > 0 ? stored : null;
  }
}

export async function cleanupTenancyFixture(
  prisma: PrismaClient,
  fixture: TenancyFixture,
): Promise<void> {
  const providerIds = (
    await prisma.modelProvider.findMany({
      where: { organizationId: fixture.organizationId },
      select: { id: true },
    })
  ).map((p) => p.id);
  await prisma.modelProviderScope.deleteMany({ where: { modelProviderId: { in: providerIds } } });
  await prisma.modelProvider.deleteMany({ where: { organizationId: fixture.organizationId } });
  await prisma.modelDefaultConfig.deleteMany({ where: { organizationId: fixture.organizationId } });
  await prisma.roleBinding.deleteMany({ where: { organizationId: fixture.organizationId } });
  await prisma.organizationUser.deleteMany({ where: { organizationId: fixture.organizationId } });
  await prisma.project.deleteMany({ where: { teamId: fixture.teamId } });
  await prisma.team.deleteMany({ where: { organizationId: fixture.organizationId } });
  await prisma.organization.deleteMany({ where: { id: fixture.organizationId } });
  await prisma.user.deleteMany({ where: { id: fixture.adminUserId } });
}
