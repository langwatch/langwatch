import {
  ApiKeyAlreadyRevokedError,
  CliKeySelectionInvalidError,
} from "@langwatch/api-key-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { fromDate } from "@langwatch/time";
/**
 * Unit coverage for the CLI login key mint mechanics: re-login and racing logins never
 * leave more than one active key per device label.
 * Spec: specs/ai-governance/cli-onboarding/login-user-scoped-key.feature
 */
import { describe, expect, it, vi } from "vitest";

import type { StoredApiKey } from "../../repositories/api-key.repository.ts";
import { MemoryApiKeyDatabase } from "../../repositories/memory/memory.api-key.database.ts";
import { MemoryApiKeyRepository } from "../../repositories/memory/memory.api-key.repository.ts";
import { ApiKeyCliService } from "../api-key-cli.service.ts";
import type { ApiKeyGrantPolicyService } from "../api-key-grant-policy.service.ts";
import type { ApiKeyLifecycleService } from "../api-key-lifecycle.service.ts";

function loginKey(overrides: Pick<StoredApiKey, "id" | "createdAt">): StoredApiKey {
  return {
    name: "CLI login - laptop",
    description: null,
    organizationId: "org_1",
    userId: "user_1",
    createdByUserId: "user_1",
    createdByDeviceLabel: "laptop",
    parentApiKeyId: null,
    lookupId: "lookup",
    permissionMode: "all",
    expiresAt: null,
    revokedAt: null,
    revocationCause: null,
    lastUsedAt: null,
    ingestSourceType: null,
    ingestionTemplateId: null,
    updatedAt: overrides.createdAt,
    grants: [],
    hashedSecret: "hashed",
    ...overrides,
  };
}

const OLD_KEY = loginKey({ id: "apikey-old", createdAt: new Date("2026-01-01T00:00:00Z") });

function revokedKey(id: string): StoredApiKey {
  return loginKey({ id, createdAt: new Date("2026-01-01T00:00:00Z") });
}

function serviceWith(options: {
  findForUser?: () => Promise<StoredApiKey[]>;
  createdKey?: { id: string; createdAt: Date };
  revoke?: ApiKeyLifecycleService["revoke"];
  extendLoginKeyExpiry?: (input: unknown) => Promise<void>;
  policy?: Partial<ApiKeyGrantPolicyService>;
}) {
  const revoke = vi.fn(options.revoke ?? ((input) => Promise.resolve(revokedKey(input.id))));
  const create = vi.fn();
  const extendLoginKeyExpiry = vi.fn(options.extendLoginKeyExpiry ?? (() => Promise.resolve()));
  const created = options.createdKey ?? {
    id: "apikey-new",
    createdAt: new Date("2026-01-02T00:00:00Z"),
  };
  create.mockResolvedValue({ token: "sk-lw-minted", apiKey: created });

  const repository = Object.assign(
    MemoryApiKeyRepository.create({ memory: MemoryApiKeyDatabase.create() }),
    {
      findForUser: options.findForUser ?? (() => Promise.resolve([])),
      extendLoginKeyExpiry,
    },
  );

  const createFollowingOwner = vi
    .fn()
    .mockResolvedValue({ token: "sk-lw-minted", apiKey: created });
  const lifecycle = createApiFixture<ApiKeyLifecycleService>({
    create,
    createFollowingOwner,
    revoke,
  });

  const policy = createApiFixture<ApiKeyGrantPolicyService>(options.policy);

  const service = ApiKeyCliService.create(
    {
      repository,
      authz: { listUserBindings: () => Promise.resolve([]) },
      projects: { listByOrganization: () => Promise.resolve({ data: [] }) },
    } as never,
    policy,
    lifecycle,
  );

  return { service, revoke, create, createFollowingOwner, created, extendLoginKeyExpiry };
}

describe("given an approval that asks for organization:delete", () => {
  const ORG_SCOPE = [{ scopeType: "ORGANIZATION" as const, scopeId: "org-1" }];

  describe("when the approval is validated on an organization scope", () => {
    /** @scenario "a CLI login key never carries organization:delete" */
    it("drops organization:delete and keeps the rest", async () => {
      const assertSelectionWithinCeiling = vi.fn(() => Promise.resolve());
      const { service } = serviceWith({ policy: { assertSelectionWithinCeiling } });

      const selection = await service.validateCliSelection({
        userId: "user-1",
        organizationId: "org-1",
        selection: {
          bindings: ORG_SCOPE,
          permissions: ["organization:view", "organization:manage", "organization:delete"],
        },
      });

      expect(selection.permissions).toEqual(["organization:manage", "organization:view"]);
      expect(assertSelectionWithinCeiling).toHaveBeenCalledWith(
        expect.objectContaining({ permissions: ["organization:view", "organization:manage"] }),
      );
    });

    /** @scenario "a CLI login key never carries organization:delete" */
    it("refuses an approval that asks for nothing else", async () => {
      const { service } = serviceWith({
        policy: { assertSelectionWithinCeiling: () => Promise.resolve() },
      });

      await expect(
        service.validateCliSelection({
          userId: "user-1",
          organizationId: "org-1",
          selection: { bindings: ORG_SCOPE, permissions: ["organization:delete"] },
        }),
      ).rejects.toThrow(CliKeySelectionInvalidError);
    });
  });

  describe("when an approval stamped before this fix reaches the exchange", () => {
    /** @scenario "a CLI login key never carries organization:delete" */
    it("mints the key without organization:delete", async () => {
      const { service, create } = serviceWith({});

      const minted = await service.mintCliLoginKey({
        userId: "user-1",
        organizationId: "org-1",
        deviceLabel: "laptop",
        selection: { bindings: ORG_SCOPE, permissions: ["organization:delete", "traces:view"] },
      });

      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ permissions: ["traces:view"] }),
      );
      expect(minted.scope.permissions).toEqual(["traces:view"]);
    });
  });
});

describe("given a CLI login key mint", () => {
  describe("when the exchange reports what it minted", () => {
    /** @scenario "the exchange reports the permissions the key was minted with" */
    it("answers the selected permissions on the scope summary, deduplicated and sorted", async () => {
      const { service } = serviceWith({});

      const minted = await service.mintCliLoginKey({
        userId: "user-1",
        organizationId: "org-1",
        deviceLabel: "laptop",
        selection: {
          bindings: [{ scopeType: "ORGANIZATION", scopeId: "org-1" }],
          permissions: ["traces:view", "project:manage", "traces:view"],
        },
      });

      expect(minted.scope).toEqual({
        kind: "organization",
        projectIds: [],
        permissions: ["project:manage", "traces:view"],
      });
    });
  });

  describe("when the login follows its owner (ADR-212)", () => {
    it("mints past the creation-time ceiling and still retires the device's previous key", async () => {
      const { service, create, createFollowingOwner, revoke } = serviceWith({
        findForUser: () => Promise.resolve([OLD_KEY]),
      });

      await service.mintCliLoginKey({
        userId: "user-1",
        organizationId: "org-1",
        deviceLabel: "laptop",
        selection: {
          bindings: [{ scopeType: "ORGANIZATION", scopeId: "org-1" }],
          permissions: ["traces:view"],
        },
        followsOwner: true,
      });

      expect(createFollowingOwner).toHaveBeenCalledTimes(1);
      expect(create).not.toHaveBeenCalled();
      expect(revoke.mock.calls.map(([input]) => input.id)).toEqual([OLD_KEY.id]);
    });
  });

  describe("when the user logs in again from the same device", () => {
    /** @scenario "re-login from the same device replaces the previous CLI key" */
    /** @scenario "A re-login from the same device retires the keys of the session it replaces" */
    it("revokes the previous key for that device label and keeps the new one", async () => {
      const { service, revoke, created } = serviceWith({
        findForUser: () => Promise.resolve([OLD_KEY]),
      });

      await service.mintCliLoginKey({
        userId: "user-1",
        organizationId: "org-1",
        deviceLabel: "laptop",
        selection: { bindings: [{ scopeType: "ORGANIZATION", scopeId: "org-1" }], permissions: [] },
      });

      expect(revoke).toHaveBeenCalledTimes(1);
      expect(revoke.mock.calls[0]?.[0]).toMatchObject({ id: OLD_KEY.id });
      expect(revoke.mock.calls[0]?.[0]).not.toMatchObject({ id: created.id });
    });
  });

  describe("when two logins for one device label race", () => {
    /** @scenario "two logins racing on one device leave the newer key alive" */
    /** @scenario "A CLI device login replaces only older keys for that device" */
    it("revokes only the keys created before its own mint", async () => {
      const staleKey = loginKey({
        id: "apikey-stale",
        createdAt: new Date("2025-12-31T00:00:00Z"),
      });
      const firstKey = loginKey({
        id: "apikey-first",
        createdAt: new Date("2026-01-01T00:00:00Z"),
      });
      const secondKey = loginKey({
        id: "apikey-second",
        createdAt: new Date("2026-01-01T00:00:05Z"),
      });

      const { service, revoke } = serviceWith({
        findForUser: () => Promise.resolve([staleKey, firstKey, secondKey]),
      });

      // The first exchange's revoke, arriving after the second mint already
      // landed: excluding only its own key is not enough without the
      // createdBefore bound, which would revoke the key the second exchange
      // just handed to the CLI.
      await service.revokeCliLoginKeysForDevice({
        userId: "user-1",
        organizationId: "org-1",
        deviceLabel: "laptop",
        exceptApiKeyId: firstKey.id,
        createdBefore: fromDate(firstKey.createdAt),
      });

      expect(revoke).toHaveBeenCalledTimes(1);
      expect(revoke).toHaveBeenCalledWith(expect.objectContaining({ id: staleKey.id }));
      expect(revoke).not.toHaveBeenCalledWith(expect.objectContaining({ id: secondKey.id }));
      expect(revoke).not.toHaveBeenCalledWith(expect.objectContaining({ id: firstKey.id }));
    });
  });

  describe("when a racing login already revoked the previous key", () => {
    /** @scenario "a previous key a racing login already revoked does not fail the re-login" */
    it("still answers with the new key", async () => {
      const { service, revoke, created } = serviceWith({
        findForUser: () => Promise.resolve([OLD_KEY]),
        revoke: (input) =>
          input.id === OLD_KEY.id
            ? Promise.reject(new ApiKeyAlreadyRevokedError(input.id))
            : Promise.resolve(revokedKey(input.id)),
      });

      const minted = await service.mintCliLoginKey({
        userId: "user-1",
        organizationId: "org-1",
        deviceLabel: "laptop",
        selection: { bindings: [{ scopeType: "ORGANIZATION", scopeId: "org-1" }], permissions: [] },
      });

      expect(minted.apiKeyId).toBe(created.id);
      expect(revoke).not.toHaveBeenCalledWith(expect.objectContaining({ id: created.id }));
    });
  });

  describe("when a re-login from the same device fails at the mint", () => {
    /** @scenario "a failed re-login leaves the previous key working" */
    it("rolls back the just-created key without ever revoking the previous one", async () => {
      const deviceRevokeError = new Error("revoke failed");
      const { service, revoke, created } = serviceWith({
        findForUser: () => Promise.resolve([OLD_KEY]),
        revoke: (input) => {
          if (input.id === OLD_KEY.id) return Promise.reject(deviceRevokeError);
          return Promise.resolve(revokedKey(input.id));
        },
      });

      await expect(
        service.mintCliLoginKey({
          userId: "user-1",
          organizationId: "org-1",
          deviceLabel: "laptop",
          selection: {
            bindings: [{ scopeType: "ORGANIZATION", scopeId: "org-1" }],
            permissions: [],
          },
        }),
      ).rejects.toThrow(deviceRevokeError);

      // The replacement created before the key it replaces is revoked: the
      // failed device-revoke rolls the new key back rather than leaving it
      // half-minted, and the old key's revoke attempt failed, so it stays
      // active — no successful revoke call ever named it.
      expect(revoke).toHaveBeenCalledWith(expect.objectContaining({ id: created.id }));
      const oldKeyRevokeAttempts = revoke.mock.results.filter(
        (_, index) => revoke.mock.calls[index]?.[0]?.id === OLD_KEY.id,
      );
      expect(oldKeyRevokeAttempts).toHaveLength(1);
    });
  });

  describe("when the user logs in again from the same device", () => {
    /** @scenario "A re-login names rotation as the cause of the login key it replaces" */
    /** @scenario "A second CLI login from the same device replaces the first key" */
    it("revokes the previous key with cause rotation, not a person's own decision", async () => {
      const { service, revoke } = serviceWith({
        findForUser: () => Promise.resolve([OLD_KEY]),
      });

      await service.mintCliLoginKey({
        userId: "user-1",
        organizationId: "org-1",
        deviceLabel: "laptop",
        selection: { bindings: [{ scopeType: "ORGANIZATION", scopeId: "org-1" }], permissions: [] },
      });

      expect(revoke).toHaveBeenCalledWith(
        expect.objectContaining({ id: OLD_KEY.id, cause: "rotation" }),
      );
    });
  });

  describe("when the same user has a login key on another device", () => {
    /** @scenario "A second CLI login from the same device replaces the first key" */
    it("leaves a key for another device untouched", async () => {
      const otherDeviceKey = {
        ...loginKey({ id: "apikey-desktop", createdAt: new Date("2026-01-01T00:00:00Z") }),
        name: "CLI login - desktop",
        createdByDeviceLabel: "desktop",
      };
      const { service, revoke } = serviceWith({
        findForUser: () => Promise.resolve([OLD_KEY, otherDeviceKey]),
      });

      await service.mintCliLoginKey({
        userId: "user-1",
        organizationId: "org-1",
        deviceLabel: "laptop",
        selection: { bindings: [{ scopeType: "ORGANIZATION", scopeId: "org-1" }], permissions: [] },
      });

      expect(revoke).toHaveBeenCalledWith(
        expect.objectContaining({ id: OLD_KEY.id, cause: "rotation" }),
      );
      expect(revoke).not.toHaveBeenCalledWith(expect.objectContaining({ id: otherDeviceKey.id }));
    });
  });

  describe("given session timing", () => {
    /** @scenario "A session's login-key expiry tracks the sooner of the refresh window and the org ceiling" */
    it("mints the login key with an expiry when session timing is supplied", async () => {
      const { service, create } = serviceWith({});

      await service.mintCliLoginKey({
        userId: "user-1",
        organizationId: "org-1",
        deviceLabel: "laptop",
        selection: { bindings: [{ scopeType: "ORGANIZATION", scopeId: "org-1" }], permissions: [] },
        sessionStartedAtMs: 1_000_000,
        maxSessionDurationDays: 0,
        refreshWindowMs: 60_000,
      });

      expect(create.mock.calls[0]![0]).toMatchObject({ expiresAt: new Date(1_000_000 + 60_000) });
    });

    it("mints with no expiry when session timing is omitted, as before", async () => {
      const { service, create } = serviceWith({});

      await service.mintCliLoginKey({
        userId: "user-1",
        organizationId: "org-1",
        deviceLabel: "laptop",
        selection: { bindings: [{ scopeType: "ORGANIZATION", scopeId: "org-1" }], permissions: [] },
      });

      expect(create.mock.calls[0]![0]).not.toHaveProperty("expiresAt");
    });
  });

  describe("when a CLI login key's expiry is extended", () => {
    /** @scenario "A session's login-key expiry tracks the sooner of the refresh window and the org ceiling" */
    it("moves the key's expiry to the new refresh window through the repository", async () => {
      const { service, extendLoginKeyExpiry } = serviceWith({});

      await service.extendCliLoginKeyExpiry({
        apiKeyId: "apikey-1",
        userId: "user-1",
        organizationId: "org-1",
        sessionStartedAtMs: Date.now() - 1000,
        maxSessionDurationDays: 0,
        refreshWindowMs: 60_000,
      });

      expect(extendLoginKeyExpiry).toHaveBeenCalledWith(
        expect.objectContaining({ id: "apikey-1", organizationId: "org-1", userId: "user-1" }),
      );
    });

    /** @scenario "A refresh extends the login key's expiry with the session" */
    it("moves the expiry to the new refresh window when the session ceiling is further off", async () => {
      const { service, extendLoginKeyExpiry } = serviceWith({});
      const before = Date.now();

      await service.extendCliLoginKeyExpiry({
        apiKeyId: "apikey-1",
        userId: "user-1",
        organizationId: "org-1",
        sessionStartedAtMs: before - 1000,
        maxSessionDurationDays: 7,
        refreshWindowMs: 60_000,
      });

      const { expiresAt } = extendLoginKeyExpiry.mock.calls[0]![0] as {
        expiresAt: { epochMilliseconds: number };
      };
      expect(expiresAt.epochMilliseconds).toBeGreaterThanOrEqual(before + 60_000);
      expect(expiresAt.epochMilliseconds).toBeLessThanOrEqual(Date.now() + 60_000);
    });

    /** @scenario "A refresh extends the login key's expiry with the session" */
    it("never moves it past the organization's max session duration from the session start", async () => {
      const { service, extendLoginKeyExpiry } = serviceWith({});
      const dayMs = 24 * 60 * 60 * 1000;
      const sessionStartedAtMs = Date.now() - 6 * dayMs;

      await service.extendCliLoginKeyExpiry({
        apiKeyId: "apikey-1",
        userId: "user-1",
        organizationId: "org-1",
        sessionStartedAtMs,
        maxSessionDurationDays: 7,
        refreshWindowMs: 3 * dayMs,
      });

      const { expiresAt } = extendLoginKeyExpiry.mock.calls[0]![0] as {
        expiresAt: { epochMilliseconds: number };
      };
      expect(expiresAt.epochMilliseconds).toBe(sessionStartedAtMs + 7 * dayMs);
    });
  });
});
