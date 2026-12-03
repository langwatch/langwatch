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
import { describe, expect, it } from "vitest";

import { MemoryApiKeyAnswerCacheRepository } from "../../repositories/memory/memory.api-key-answer-cache.repository.ts";
import { MemoryApiKeyDatabase } from "../../repositories/memory/memory.api-key.database.ts";
import { MemoryApiKeyRepository } from "../../repositories/memory/memory.api-key.repository.ts";
import { ApiKeyGrantPolicyService } from "../api-key-grant-policy.service.ts";
import { ApiKeyLifecycleService } from "../api-key-lifecycle.service.ts";
import { ApiKeyTokenResolutionService } from "../api-key-token-resolution.service.ts";
import { ApiKeyTokenService } from "../api-key-token.service.ts";

const ORG_ID = "org_1";
const ORG_ADMIN = [{ role: "ADMIN" as const, scopeType: "ORGANIZATION" as const, scopeId: ORG_ID }];

/** Who stands where, keyed `organisation/person`, and the keys that hold nothing as a ceiling. */
type Standing = { outOfStanding: Set<string>; suspended: Set<string>; emptyKeys: Set<string> };

const standingOf =
  ({ outOfStanding, suspended }: Standing): AuthzApi["getStanding"] =>
  async ({ organizationId, userId }): Promise<AuthzStanding> => ({
    person: userId === null || !outOfStanding.has(`${organizationId}/${userId}`),
    organization: !suspended.has(organizationId),
  });

const beyondCallerOf =
  ({ emptyKeys }: Standing): AuthzApi["findPermissionsBeyondCaller"] =>
  async ({ caller, permissions }) =>
    caller.type === "apiKey" && emptyKeys.has(caller.id ?? "") ? permissions : [];

function harness({
  outOfStanding = [],
  suspended = [],
}: {
  outOfStanding?: string[];
  suspended?: string[];
} = {}) {
  const standing: Standing = {
    outOfStanding: new Set(outOfStanding.map((userId) => `${ORG_ID}/${userId}`)),
    suspended: new Set(suspended),
    emptyKeys: new Set(),
  };
  const database = MemoryApiKeyDatabase.create();
  const repository = MemoryApiKeyRepository.create({ memory: database });
  const authz = createApiFixture<AuthzApi>({
    getStanding: standingOf(standing),
    hasPermission: async () => true,
    findPermissionsBeyondCaller: beyondCallerOf(standing),
    listApiKeyBindings: async () => [],
  });
  const dependencies = {
    authz,
    grants: createApiFixture<AuthzApi>({
      attachBindings: async () => ({ attached: [], duplicates: [] }),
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
  const putOutOfStanding = (userId: string) => standing.outOfStanding.add(`${ORG_ID}/${userId}`);
  const emptyCeiling = (apiKeyId: string) => standing.emptyKeys.add(apiKeyId);

  return {
    lifecycle,
    resolution,
    repository,
    rows: () => database.keys(),
    putOutOfStanding,
    emptyCeiling,
  };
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
      const { lifecycle, rows } = harness();

      const written = await lifecycle.writeDisabled({
        name: "service",
        userId: null,
        createdByUserId: "alice",
        organizationId: ORG_ID,
        permissionMode: "all",
        bindings: ORG_ADMIN,
      });

      expect(rows()).toEqual([
        expect.objectContaining({ id: written.id, lineageUserId: "alice", lineageApiKeyId: null }),
      ]);
    });
  });

  describe("when a personal key is created for its owner", () => {
    /** @scenario A key made by a person records that person */
    it("records the owner as the key's person", async () => {
      const { lifecycle, rows } = harness();

      const written = await lifecycle.writeDisabled({
        name: "personal",
        userId: "bob",
        createdByUserId: "alice",
        organizationId: ORG_ID,
        permissionMode: "all",
        bindings: ORG_ADMIN,
      });

      expect(rows()).toEqual([
        expect.objectContaining({ id: written.id, lineageUserId: "bob", lineageApiKeyId: null }),
      ]);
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
      const { lifecycle, repository, emptyCeiling } = harness();
      const service = await lifecycle.create({
        name: "service",
        userId: null,
        createdByUserId: "alice",
        organizationId: ORG_ID,
        permissionMode: "all",
        bindings: ORG_ADMIN,
      });
      emptyCeiling(service.apiKey.id);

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
      const { lifecycle, resolution, putOutOfStanding } = harness();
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
      putOutOfStanding("alice");

      await expect(resolution.findVerifiedToken({ token: parent.token })).resolves.toBeNull();
      await expect(resolution.findVerifiedToken({ token: child.token })).resolves.toBeNull();
    });
  });

  describe("when the person a key descends from is in standing", () => {
    /** @scenario A key whose person is in standing keeps working */
    it("resolves the key while someone else is out of standing", async () => {
      const { lifecycle, resolution } = harness({ outOfStanding: ["mallory"] });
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
      const { lifecycle, rows } = harness({ suspended: [ORG_ID] });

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
      expect(rows()).toEqual([]);
    });
  });

  describe("when a platform operator's staff access key is minted there", () => {
    /** @scenario A staff access key is still minted in a suspended organisation */
    it("writes the key", async () => {
      const { lifecycle, rows } = harness({ suspended: [ORG_ID] });

      const written = await lifecycle.writeDisabled({
        name: STAFF_READ_KEY_NAME,
        isSystemManaged: true,
        userId: null,
        createdByUserId: null,
        organizationId: ORG_ID,
        permissionMode: "restricted",
        permissions: ["traces:view"],
        bindings: [{ role: "CUSTOM", scopeType: "ORGANIZATION", scopeId: ORG_ID }],
      });

      expect(rows()).toEqual([
        expect.objectContaining({ id: written.id, name: STAFF_READ_KEY_NAME }),
      ]);
    });
  });
});
