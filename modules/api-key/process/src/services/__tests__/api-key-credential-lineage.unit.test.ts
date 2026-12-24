/**
 * A key records the person and the key it descends from, stops with that person, and a
 * suspended organisation mints none (ADR-210).
 * Spec: modules/api-key/specs/credential-lineage.feature
 */
import { STAFF_READ_KEY_NAME } from "@langwatch/api-key-contract";
import type { AuthzApi, AuthzStanding } from "@langwatch/authz-contract";
import { HandledError } from "@langwatch/handled-error";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { MemoryApiKeyAnswerCacheRepository } from "../../repositories/memory/memory.api-key-answer-cache.repository.ts";
import { MemoryApiKeyDatabase } from "../../repositories/memory/memory.api-key.database.ts";
import { MemoryApiKeyRepository } from "../../repositories/memory/memory.api-key.repository.ts";
import { ApiKeyGrantPolicyService } from "../api-key-grant-policy.service.ts";
import { ApiKeyLifecycleService } from "../api-key-lifecycle.service.ts";
import { ApiKeyTokenResolutionService } from "../api-key-token-resolution.service.ts";
import { ApiKeyTokenService } from "../api-key-token.service.ts";

const ORG_ID = "org_1";
const ORG_ADMIN = [{ role: "ADMIN" as const, scopeType: "ORGANIZATION" as const, scopeId: ORG_ID }];

function harness({
  outOfStanding = [],
  organization = true,
}: {
  outOfStanding?: string[];
  organization?: boolean;
} = {}) {
  const repository = MemoryApiKeyRepository.create({ memory: MemoryApiKeyDatabase.create() });
  const create = vi.spyOn(repository, "create");
  const getStanding = vi.fn<AuthzApi["getStanding"]>(
    async ({ userId }): Promise<AuthzStanding> => ({
      person: userId === null || !outOfStanding.includes(userId),
      organization,
    }),
  );
  const findPermissionsBeyondCaller = vi.fn<AuthzApi["findPermissionsBeyondCaller"]>(
    async () => [],
  );
  const authz = createApiFixture<AuthzApi>({
    getStanding,
    hasPermission: async () => true,
    findPermissionsBeyondCaller,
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
    bindingIds: { generateBindingId: () => "rb_new" },
    legacyGrants: { mint: () => undefined },
    tokens: ApiKeyTokenService.create("test-pepper"),
  };
  const policy = ApiKeyGrantPolicyService.create(dependencies);
  const answers = MemoryApiKeyAnswerCacheRepository.create();
  const resolution = ApiKeyTokenResolutionService.create({ ...dependencies, repository, answers });
  const lifecycle = ApiKeyLifecycleService.create({ ...dependencies, repository }, policy, {
    forget: async () => void 0,
  });

  return { lifecycle, resolution, repository, create, getStanding, findPermissionsBeyondCaller };
}

async function codeOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return HandledError.isHandled(error) ? error.code : error;
  }
  return null;
}

describe("a key's lineage", () => {
  describe("when a person creates a service key through their session", () => {
    /** @scenario A key made by a person records that person */
    it("records the person who asked as the key's person", async () => {
      const { lifecycle, create } = harness();

      await lifecycle.writeDisabled({
        name: "service",
        userId: null,
        createdByUserId: "alice",
        organizationId: ORG_ID,
        permissionMode: "all",
        bindings: ORG_ADMIN,
      });

      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ lineageUserId: "alice", lineageApiKeyId: null }),
      );
    });
  });

  describe("when a personal key is created for its owner", () => {
    /** @scenario A key made by a person records that person */
    it("records the owner as the key's person", async () => {
      const { lifecycle, create } = harness();

      await lifecycle.writeDisabled({
        name: "personal",
        userId: "bob",
        createdByUserId: "alice",
        organizationId: ORG_ID,
        permissionMode: "all",
        bindings: ORG_ADMIN,
      });

      expect(create).toHaveBeenCalledWith(expect.objectContaining({ lineageUserId: "bob" }));
    });
  });

  describe("when a chain of service keys each creates the next", () => {
    /** @scenario A chain of service keys still resolves to a person */
    it("carries the first person and records each requesting key", async () => {
      const { lifecycle, repository } = harness();
      const first = await lifecycle.create({
        name: "first",
        userId: null,
        createdByUserId: "alice",
        organizationId: ORG_ID,
        permissionMode: "all",
        bindings: ORG_ADMIN,
      });
      const second = await lifecycle.create({
        name: "second",
        userId: null,
        createdByUserId: null,
        callerApiKeyId: first.apiKey.id,
        organizationId: ORG_ID,
        permissionMode: "all",
        bindings: ORG_ADMIN,
      });
      const third = await lifecycle.create({
        name: "third",
        userId: null,
        createdByUserId: null,
        callerApiKeyId: second.apiKey.id,
        organizationId: ORG_ID,
        permissionMode: "all",
        bindings: ORG_ADMIN,
      });

      const stored = await repository.findById({ id: third.apiKey.id });
      expect(stored).toMatchObject({ lineageUserId: "alice", lineageApiKeyId: second.apiKey.id });
    });
  });

  describe("when a key names its requesting key for lineage only", () => {
    /** @scenario A project key provisioned through an API key descends from that key */
    it("records that key's person and the key, and bounds the grants by nobody but the person", async () => {
      const { lifecycle, repository, findPermissionsBeyondCaller } = harness();
      const service = await lifecycle.create({
        name: "service",
        userId: null,
        createdByUserId: "alice",
        organizationId: ORG_ID,
        permissionMode: "all",
        bindings: ORG_ADMIN,
      });
      findPermissionsBeyondCaller.mockClear();

      const project = await lifecycle.create({
        name: "project key",
        userId: null,
        createdByUserId: null,
        requestingApiKeyId: service.apiKey.id,
        organizationId: ORG_ID,
        permissionMode: "all",
        bindings: ORG_ADMIN,
      });

      const stored = await repository.findById({ id: project.apiKey.id });
      expect(stored).toMatchObject({ lineageUserId: "alice", lineageApiKeyId: service.apiKey.id });
      const principals = findPermissionsBeyondCaller.mock.calls.map(([args]) => args.caller);
      expect(principals).not.toContainEqual(expect.objectContaining({ type: "apiKey" }));
    });
  });

  describe("when a run key is minted under a service key with no requesting key named", () => {
    /** @scenario A key minted under a parent key carries the parent's person */
    it("carries the parent's person and records the parent", async () => {
      const { lifecycle, repository } = harness();
      const parent = await lifecycle.create({
        name: "service",
        userId: null,
        createdByUserId: "alice",
        organizationId: ORG_ID,
        permissionMode: "all",
        bindings: ORG_ADMIN,
      });
      const run = await lifecycle.create({
        name: "run",
        userId: null,
        createdByUserId: null,
        parentApiKeyId: parent.apiKey.id,
        organizationId: ORG_ID,
        permissionMode: "all",
        bindings: ORG_ADMIN,
      });

      const stored = await repository.findById({ id: run.apiKey.id });
      expect(stored).toMatchObject({ lineageUserId: "alice", lineageApiKeyId: parent.apiKey.id });
    });
  });
});

describe("a key held to its person's standing", () => {
  describe("when the person a service key descends from is out of standing", () => {
    /** @scenario A key stops when the person it descends from loses standing */
    it("refuses the key, and every key it made", async () => {
      const outOfStanding: string[] = [];
      const { lifecycle, resolution, getStanding } = harness({ outOfStanding });
      const parent = await lifecycle.create({
        name: "parent",
        userId: null,
        createdByUserId: "alice",
        organizationId: ORG_ID,
        permissionMode: "all",
        bindings: ORG_ADMIN,
      });
      const child = await lifecycle.create({
        name: "child",
        userId: null,
        callerApiKeyId: parent.apiKey.id,
        organizationId: ORG_ID,
        permissionMode: "all",
        bindings: ORG_ADMIN,
      });
      outOfStanding.push("alice");

      await expect(resolution.findVerifiedToken({ token: parent.token })).resolves.toBeNull();
      await expect(resolution.findVerifiedToken({ token: child.token })).resolves.toBeNull();
      expect(getStanding).toHaveBeenCalledWith({ organizationId: ORG_ID, userId: "alice" });
    });
  });

  describe("when the person a key descends from is in standing", () => {
    /** @scenario A key whose person is in standing keeps working */
    it("resolves the key", async () => {
      const { lifecycle, resolution } = harness();
      const key = await lifecycle.create({
        name: "service",
        userId: null,
        createdByUserId: "alice",
        organizationId: ORG_ID,
        permissionMode: "all",
        bindings: ORG_ADMIN,
      });

      await expect(resolution.findVerifiedToken({ token: key.token })).resolves.toMatchObject({
        id: key.apiKey.id,
      });
    });
  });

  describe("when a key written before lineage has an owner out of standing", () => {
    /** @scenario A key with no lineage keeps today's behaviour */
    it("holds the owner to standing in the person's place", async () => {
      const { resolution, repository } = harness({ outOfStanding: ["carol"] });
      const tokens = ApiKeyTokenService.create("test-pepper");
      const generated = tokens.generate();
      await repository.create({
        name: "older",
        description: null,
        lookupId: generated.lookupId,
        hashedSecret: generated.hashedSecret,
        permissionMode: "all",
        userId: "carol",
        createdByUserId: null,
        organizationId: ORG_ID,
        expiresAt: null,
        ingestSourceType: null,
        ingestionTemplateId: null,
        startsDisabled: false,
        grants: [],
      });

      await expect(resolution.findVerifiedToken({ token: generated.token })).resolves.toBeNull();
    });
  });
});

describe("a suspended organisation", () => {
  describe("when a key is created in an organisation where nobody stands", () => {
    /** @scenario A suspended organisation creates no API key by any route */
    it("refuses with organization_suspended and writes nothing", async () => {
      const { lifecycle, create } = harness({ organization: false });

      expect(
        await codeOf(() =>
          lifecycle.writeDisabled({
            name: "service",
            userId: null,
            createdByUserId: "alice",
            organizationId: ORG_ID,
            permissionMode: "all",
            bindings: ORG_ADMIN,
          }),
        ),
      ).toBe("organization_suspended");
      expect(create).not.toHaveBeenCalled();
    });
  });

  describe("when a platform operator's staff access key is minted there", () => {
    /** @scenario A staff access key is still minted in a suspended organisation */
    it("writes the key", async () => {
      const { lifecycle, create } = harness({ organization: false });

      await lifecycle.writeDisabled({
        name: STAFF_READ_KEY_NAME,
        isSystemManaged: true,
        userId: null,
        createdByUserId: null,
        organizationId: ORG_ID,
        permissionMode: "restricted",
        permissions: ["traces:view"],
        bindings: [{ role: "CUSTOM", scopeType: "ORGANIZATION", scopeId: ORG_ID }],
      });

      expect(create).toHaveBeenCalled();
    });
  });
});
