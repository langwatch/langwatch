/**
 * @vitest-environment node
 * A chain of keys on real Postgres (ADR-210): each row stores the person and the requesting key
 * it descends from, and the chain stops with that person.
 * Spec: modules/api-key/specs/credential-lineage.feature
 */
import { randomUUID } from "node:crypto";

import type { AuthzApi } from "@langwatch/authz-contract";
import { createLogger } from "@langwatch/observability";
import type { OrganizationApi } from "@langwatch/organization-contract";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ApiKeyGrantPolicyService } from "../../../services/api-key-grant-policy.service.ts";
import { ApiKeyLifecycleService } from "../../../services/api-key-lifecycle.service.ts";
import { ApiKeyTokenResolutionService } from "../../../services/api-key-token-resolution.service.ts";
import { ApiKeyTokenService } from "../../../services/api-key-token.service.ts";
import { MemoryApiKeyAnswerCacheRepository } from "../../memory/memory.api-key-answer-cache.repository.ts";
import { PrismaApiKeyRepository } from "../prisma.api-key.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

describe.skipIf(!DB_URL)("a chain of keys on Postgres", () => {
  const ns = `apikey-lineage-${randomUUID().slice(0, 8)}`;
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:api-key:test:lineage"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client;
  const repository = PrismaApiKeyRepository.create({ prisma });
  const person = `person-${ns}`;
  const outOfStanding = new Set<string>();
  let organizationId = "";

  const authz = createApiFixture<AuthzApi>({
    getStanding: async ({ userId }) => ({
      person: userId === null || !outOfStanding.has(userId),
      organization: true,
    }),
    hasPermission: async () => true,
    findPermissionsBeyondCaller: async () => [],
    listApiKeyBindings: async () => [],
  });
  const dependencies = {
    authz,
    grants: createApiFixture<AuthzApi>({
      attachBindings: async () => ({ attached: [], duplicates: [] }),
      resolveGrantId: async ({ principal, scope, resourceToken }) =>
        `grant:${principal.id}:${scope.type}:${scope.id}:${resourceToken}`,
    }),
    organizations: createApiFixture<OrganizationApi>({}),
    projects: createApiFixture<ProjectApi>({}),
    bindingIds: { generateBindingId: () => `rb-${randomUUID()}` },
    legacyGrants: { mint: () => undefined },
    tokens: ApiKeyTokenService.create("test-pepper"),
  };
  const lifecycle = ApiKeyLifecycleService.create(
    { ...dependencies, repository },
    ApiKeyGrantPolicyService.create(dependencies),
    { forget: async () => void 0 },
  );
  const resolution = ApiKeyTokenResolutionService.create({
    ...dependencies,
    repository,
    answers: MemoryApiKeyAnswerCacheRepository.create(),
  });
  const service = (name: string, callerApiKeyId?: string) =>
    lifecycle.create({
      name: `${name}-${ns}`,
      userId: null,
      createdByUserId: callerApiKeyId ? null : person,
      callerApiKeyId: callerApiKeyId ?? null,
      organizationId,
      permissionMode: "all",
      bindings: [{ role: "ADMIN", scopeType: "ORGANIZATION", scopeId: organizationId }],
    });

  beforeAll(async () => {
    const organization = await prisma.organization.create({
      data: { name: "ACME", slug: `--${ns}` },
    });
    organizationId = organization.id;
  });

  afterAll(async () => {
    await prisma.apiKey.deleteMany({ where: { organizationId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.$disconnect();
  });

  /** @scenario A chain of service keys still resolves to a person */
  it("stores the first person and each requesting key on every row", async () => {
    const first = await service("first");
    const second = await service("second", first.apiKey.id);
    const third = await service("third", second.apiKey.id);

    const rows = await prisma.apiKey.findMany({
      where: { id: { in: [first.apiKey.id, second.apiKey.id, third.apiKey.id] } },
      select: { id: true, lineageUserId: true, lineageApiKeyId: true },
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(first.apiKey.id)).toMatchObject({
      lineageUserId: person,
      lineageApiKeyId: null,
    });
    expect(byId.get(second.apiKey.id)).toMatchObject({
      lineageUserId: person,
      lineageApiKeyId: first.apiKey.id,
    });
    expect(byId.get(third.apiKey.id)).toMatchObject({
      lineageUserId: person,
      lineageApiKeyId: second.apiKey.id,
    });
  });

  /** @scenario A key somebody else rotated names them as its maker */
  it("names a new maker with the new secret, and keeps the old one when none is given", async () => {
    const { apiKey } = await service("rotated");
    const rotate = (maker: { createdByUserId?: string }) =>
      repository.rotateSecret({
        id: apiKey.id,
        organizationId,
        lookupId: `lookup-${randomUUID()}`,
        hashedSecret: "hashed",
        ...maker,
      });

    expect((await rotate({})).createdByUserId).toBe(person);
    expect((await rotate({ createdByUserId: "admin" })).createdByUserId).toBe("admin");
    expect((await rotate({})).createdByUserId).toBe("admin");
  });

  /** @scenario A key stops when the person it descends from loses standing */
  it("stops the whole chain once its person is out of standing", async () => {
    const first = await service("stop-first");
    const second = await service("stop-second", first.apiKey.id);
    await expect(resolution.findVerifiedToken({ token: second.token })).resolves.toMatchObject({
      id: second.apiKey.id,
    });

    outOfStanding.add(person);
    const fresh = ApiKeyTokenResolutionService.create({
      ...dependencies,
      repository,
      answers: MemoryApiKeyAnswerCacheRepository.create(),
    });

    await expect(fresh.findVerifiedToken({ token: first.token })).resolves.toBeNull();
    await expect(fresh.findVerifiedToken({ token: second.token })).resolves.toBeNull();
    outOfStanding.delete(person);
  });
});
