/**
 * Rotating a key through the application over memory stores: a new secret on the same key,
 * the old one refused at once, and the same caller rule as revoke.
 *
 * @see specs/api-keys/api-key-rotation.feature
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 */
import { HIDDEN_SYSTEM_KEY_NAMES } from "@langwatch/api-key-contract";
import { PERSONAL_PROJECTS_VIEW_PERMISSION } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import { type OrganizationApi, TeamNotFoundError } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { MemorySharedCredentialStore } from "@langwatch/secrets/shared-credential";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { fromDate } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { MemoryApiKeyChannels } from "../../channels/memory/memory.api-key.channels.ts";
import { MemoryApiKeyAnswerCacheRepository } from "../../repositories/memory/memory.api-key-answer-cache.repository.ts";
import { MemoryApiKeyDatabase } from "../../repositories/memory/memory.api-key.database.ts";
import { MemoryApiKeyRepository } from "../../repositories/memory/memory.api-key.repository.ts";
import { MemorySigningKeyUsageRepository } from "../../repositories/memory/memory.signing-key-usage.repository.ts";
import { MemorySigningKeyRepository } from "../../repositories/memory/memory.signing-key.repository.ts";
import { ApiKeyTokenService } from "../../services/api-key-token.service.ts";
import { ApiKeyModule } from "../api-key.app.ts";

const ORG_ID = "acme";
const FOREIGN_ORG_ID = "globex";
const PEPPER = "pepper";
const ADA = { id: "ada" };
const MAX = { id: "max" };
const VIC = { id: "vic" };
const VERA = { id: "vera" };
const OLIVE = { id: "olive" };
/** Given the right while it was open, and since suspended: her membership confers nothing. */
const SUE = { id: "sue" };
/** Given the right once, for a time that has passed. */
const EVE = { id: "eve" };
/** Whose personal project each is, and which record names them: the project's own or its team's. */
const PERSONAL_PROJECTS = [
  { id: "project-max", ownerUserId: MAX.id, teamOwnerUserId: MAX.id },
  { id: "project-olive", ownerUserId: null, teamOwnerUserId: OLIVE.id },
  { id: "project-vera", ownerUserId: VERA.id, teamOwnerUserId: VERA.id },
];

type KeyOverrides = {
  name?: string;
  organizationId?: string;
  userId?: string | null;
  createdByUserId?: string | null;
  expiresAt?: Date | null;
  isSystemManaged?: boolean;
};

type Binding = Awaited<ReturnType<AuthzApi["listUserBindings"]>>[number];
const bindingOf = (userId: string, overrides: Partial<Binding>): Binding => ({
  id: `grant-${userId}`,
  organizationId: ORG_ID,
  userId,
  groupId: null,
  apiKeyId: null,
  role: "CUSTOM",
  customRoleId: null,
  scopeType: "ORGANIZATION",
  scopeId: ORG_ID,
  createdAt: new Date("2026-12-01T00:00:00Z"),
  expiresAt: null,
  user: null,
  group: null,
  apiKey: null,
  customRole: null,
  ...overrides,
});
/** What each person's grants say, a suspended person's included, as the listing answers. */
const BINDINGS: Readonly<Record<string, readonly Binding[]>> = {
  [ADA.id]: [bindingOf(ADA.id, { role: "ADMIN" })],
  [MAX.id]: [bindingOf(MAX.id, { customRoleId: "role-analyst" })],
  [VERA.id]: [bindingOf(VERA.id, { customRoleId: "role-looker" })],
  [SUE.id]: [bindingOf(SUE.id, { customRoleId: "role-looker" })],
  [EVE.id]: [
    bindingOf(EVE.id, {
      customRoleId: "role-looker",
      expiresAt: new Date("2026-01-01T00:00:00Z"),
    }),
  ],
};
const ROLES = [
  { id: "role-analyst", name: "Analyst", permissions: ["traces:view"] },
  { id: "role-looker", name: "Looker", permissions: [PERSONAL_PROJECTS_VIEW_PERMISSION] },
];

/** `closed`: overseer access is off, so personal projects are closed to the admins. */
async function appOver({ closed = false }: { closed?: boolean } = {}) {
  const database = MemoryApiKeyDatabase.create();
  const apiKeys = MemoryApiKeyRepository.create({ memory: database });
  const tokens = ApiKeyTokenService.create(PEPPER);
  const resolver = SecretsResolver.over(
    SecretsChain.start({ environment: { API_KEY_PEPPER: PEPPER } }).withEnv(),
  );
  const app = await ApiKeyModule.create({
    repositories: {
      apiKeys,
      answers: MemoryApiKeyAnswerCacheRepository.create(),
      sandboxKeys: MemorySharedCredentialStore.create(),
      runKeys: MemorySharedCredentialStore.create(),
      heldKeys: MemorySharedCredentialStore.create(),
      signingKeys: MemorySigningKeyRepository.create(),
      signingKeyUsage: MemorySigningKeyUsageRepository.create(),
    },
    channels: MemoryApiKeyChannels.create(),
    dependencies: {
      authorization: createApiFixture<AuthzApi>({
        getStanding: async () => ({ person: true, organization: true }),
        hasPermission: async ({ permission }) => permission === "organization:view",
        findRolePermissions: async ({ roleIds }) => ROLES.filter(({ id }) => roleIds.includes(id)),
        findClosedPersonalProjects: async ({ asker, projectIds }) =>
          new Set(closed && asker.type === "organizationAdmins" ? projectIds : []),
        listUserBindings: async ({ userId }) => [...(BINDINGS[userId] ?? [])],
        listApiKeyBindings: vi.fn(async () => []),
        revokeBindingsWhere: vi.fn(async () => 0),
      }),
      organizations: createApiFixture<OrganizationApi>({
        getMember: vi.fn(async ({ userId }: { userId: string }) => ({
          role: userId === ADA.id ? "ADMIN" : "MEMBER",
        })) as never,
        getPersonalWorkspace: async ({ userId }: { userId?: string }) => {
          const project = PERSONAL_PROJECTS.find((row) => row.teamOwnerUserId === userId);
          if (!project) throw new TeamNotFoundError();
          return { project: { id: project.id } } as never;
        },
      }),
      projects: createApiFixture<ProjectApi>({
        findPersonalProjectIds: async ({ ownerUserIds }) =>
          PERSONAL_PROJECTS.filter(
            ({ ownerUserId }) => ownerUserId !== null && ownerUserIds?.includes(ownerUserId),
          ).map(({ id }) => id),
      }),
    },
    secrets: resolver.scopeTo("api-key", Object.values(ApiKeyModule.secrets)),
  });

  const mintKey = async (overrides: KeyOverrides = {}) => {
    const generated = tokens.generate();
    const row = await apiKeys.create({
      name: overrides.name ?? "ci",
      description: "deploys",
      lookupId: generated.lookupId,
      hashedSecret: generated.hashedSecret,
      permissionMode: "all",
      userId: overrides.userId === undefined ? MAX.id : overrides.userId,
      createdByUserId: overrides.createdByUserId === undefined ? MAX.id : overrides.createdByUserId,
      organizationId: overrides.organizationId ?? ORG_ID,
      expiresAt: overrides.expiresAt ? fromDate(overrides.expiresAt) : null,
      ingestSourceType: null,
      ingestionTemplateId: null,
      isSystemManaged: overrides.isSystemManaged ?? false,
      startsDisabled: false,
      grants: [],
    });
    return { id: row.id, token: generated.token };
  };
  const rowOf = (id: string) => database.keys().find((key) => key.id === id);

  return { app, mintKey, rowOf };
}

describe("given a live personal key owned by max", () => {
  describe("when max rotates it", () => {
    /** @scenario Rotating answers a new secret once and keeps the key's id */
    it("answers a new token for the same key, with its settings untouched", async () => {
      const { app, mintKey, rowOf } = await appOver();
      const { id, token } = await mintKey();
      const before = rowOf(id);

      const rotated = await app.rotateKey({ organizationId: ORG_ID, apiKeyId: id }, MAX);

      expect(rotated.token).toMatch(/^sk-lw-/);
      expect(rotated.token).not.toBe(token);
      expect(rotated.apiKey.id).toBe(id);
      const after = rowOf(id);
      expect(after).toMatchObject({
        id,
        name: before?.name,
        description: before?.description,
        permissionMode: before?.permissionMode,
        userId: before?.userId,
        createdAt: before?.createdAt,
        revokedAt: null,
      });
      expect(after?.lookupId).not.toBe(before?.lookupId);
      expect(after?.hashedSecret).not.toBe(before?.hashedSecret);
    });

    /** @scenario The old secret is refused at once and the new one is accepted */
    it("refuses the old token and accepts the new one as the same key", async () => {
      const { app, mintKey } = await appOver();
      const { id, token } = await mintKey();
      // Resolved once first, so the old secret's answer is held when the rotation lands.
      expect((await app.findVerifiedToken({ token }))?.id).toBe(id);

      const rotated = await app.rotateKey({ organizationId: ORG_ID, apiKeyId: id }, MAX);

      expect(await app.findVerifiedToken({ token })).toBeNull();
      expect((await app.findVerifiedToken({ token: rotated.token }))?.id).toBe(id);
    });
  });

  describe("when someone else rotates it", () => {
    /** @scenario Only the key's owner or an organization admin may rotate it */
    it("refuses a member who does not own it and leaves the secret as it was", async () => {
      const { app, mintKey, rowOf } = await appOver();
      const { id, token } = await mintKey();
      const before = rowOf(id);

      await expect(
        app.rotateKey({ organizationId: ORG_ID, apiKeyId: id }, VIC),
      ).rejects.toMatchObject({ code: "api_key_not_owned", httpStatus: 403 });
      expect(rowOf(id)?.hashedSecret).toBe(before?.hashedSecret);
      expect((await app.findVerifiedToken({ token }))?.id).toBe(id);
    });

    /** @scenario Only the key's owner or an organization admin may rotate it */
    it("lets an organization admin rotate it", async () => {
      const { app, mintKey } = await appOver();
      const { id } = await mintKey();

      const rotated = await app.rotateKey({ organizationId: ORG_ID, apiKeyId: id }, ADA);

      expect(rotated.apiKey.id).toBe(id);
    });

    /** @scenario A key somebody else rotated names them as its maker */
    it.each([
      ["its owner made", MAX.id],
      ["names no maker", null],
    ])("records the admin who rotated a key that %s, and keeps it so", async (_which, maker) => {
      const { app, mintKey, rowOf } = await appOver();
      const { id } = await mintKey({ createdByUserId: maker });

      await app.rotateKey({ organizationId: ORG_ID, apiKeyId: id }, ADA);
      expect(rowOf(id)).toMatchObject({ userId: MAX.id, createdByUserId: ADA.id });

      await app.rotateKey({ organizationId: ORG_ID, apiKeyId: id }, MAX);
      expect(rowOf(id)).toMatchObject({ userId: MAX.id, createdByUserId: ADA.id });
    });

    /** @scenario A key somebody else rotated names them as its maker */
    it.each([
      ["its owner rotates a key", { createdByUserId: null }, MAX, null],
      ["an admin rotates a key with no owner", { userId: null }, ADA, MAX.id],
    ])("leaves the maker as it was when %s", async (_what, overrides, by, maker) => {
      const { app, mintKey, rowOf } = await appOver();
      const { id } = await mintKey(overrides);

      await app.rotateKey({ organizationId: ORG_ID, apiKeyId: id }, by);

      expect(rowOf(id)?.createdByUserId).toBe(maker);
    });

    /** @scenario An operator acting as a member cannot rotate a key */
    it("refuses an operator impersonating the owner, as a mint does", async () => {
      const { app, mintKey, rowOf } = await appOver();
      const { id } = await mintKey();
      const before = rowOf(id);

      await expect(
        app.rotateKey(
          { organizationId: ORG_ID, apiKeyId: id },
          { id: MAX.id, impersonatorId: "operator" },
        ),
      ).rejects.toMatchObject({ httpStatus: 403 });
      expect(rowOf(id)).toEqual(before);
    });
  });
});

describe("given a key that may not be rotated", () => {
  /** @scenario A revoked, expired, system or foreign key cannot be rotated */
  it("refuses a revoked key", async () => {
    const { app, mintKey, rowOf } = await appOver();
    const { id } = await mintKey();
    await app.revokeKey({ organizationId: ORG_ID, apiKeyId: id }, MAX);
    const before = rowOf(id);

    await expect(
      app.rotateKey({ organizationId: ORG_ID, apiKeyId: id }, MAX),
    ).rejects.toMatchObject({ code: "api_key_already_revoked" });
    expect(rowOf(id)).toEqual(before);
  });

  /** @scenario A revoked, expired, system or foreign key cannot be rotated */
  it("refuses an expired key, whose new secret would be dead", async () => {
    const { app, mintKey, rowOf } = await appOver();
    const { id } = await mintKey({ expiresAt: new Date(Date.now() - 60_000) });
    const before = rowOf(id);

    await expect(
      app.rotateKey({ organizationId: ORG_ID, apiKeyId: id }, MAX),
    ).rejects.toMatchObject({ code: "api_key_expired", httpStatus: 409 });
    expect(rowOf(id)).toEqual(before);
  });

  /** @scenario A revoked, expired, system or foreign key cannot be rotated */
  it("answers a key the platform minted for itself as not found", async () => {
    const { app, mintKey, rowOf } = await appOver();
    const { id } = await mintKey({ name: HIDDEN_SYSTEM_KEY_NAMES[0], isSystemManaged: true });
    const before = rowOf(id);

    await expect(
      app.rotateKey({ organizationId: ORG_ID, apiKeyId: id }, ADA),
    ).rejects.toMatchObject({ code: "api_key_not_found", httpStatus: 404 });
    expect(rowOf(id)).toEqual(before);
  });

  /** @scenario A revoked, expired, system or foreign key cannot be rotated */
  it("answers a key in another organization as not found", async () => {
    const { app, mintKey, rowOf } = await appOver();
    const { id } = await mintKey({ organizationId: FOREIGN_ORG_ID, userId: "globex-user" });
    const before = rowOf(id);

    await expect(
      app.rotateKey({ organizationId: ORG_ID, apiKeyId: id }, ADA),
    ).rejects.toMatchObject({ code: "api_key_not_found", httpStatus: 404 });
    expect(rowOf(id)).toEqual(before);
  });
});

describe("given a key whose person owns a personal project", () => {
  const OWNER_ONLY = { code: "personal_project_key_owner_only", httpStatus: 403 };
  const rotate = (id: string) => ({ organizationId: ORG_ID, apiKeyId: id });

  describe("when personal projects are closed to admins", () => {
    /** @scenario "PP07 Only its person rotates a key once personal projects are closed" */
    it.each([MAX, OLIVE])(
      "refuses an admin, and the secret of $id keeps working",
      async (owner) => {
        const { app, mintKey } = await appOver({ closed: true });
        const { id, token } = await mintKey({ userId: owner.id });

        await expect(app.rotateKey(rotate(id), ADA)).rejects.toMatchObject(OWNER_ONLY);
        expect((await app.findVerifiedToken({ token }))?.id).toBe(id);
        await expect(app.rotateKey(rotate(id), owner)).resolves.toMatchObject({ apiKey: { id } });
      },
    );

    /** @scenario "PP07 Only its person rotates a key once personal projects are closed" */
    it.each([null, VIC.id])("lets an admin rotate a key of %s, who owns none", async (userId) => {
      const { app, mintKey } = await appOver({ closed: true });
      const { id } = await mintKey({ userId });

      await expect(app.rotateKey(rotate(id), ADA)).resolves.toMatchObject({ apiKey: { id } });
    });
  });

  describe("when overseer access is on", () => {
    /** @scenario "PP07c With overseer access on, an admin rotates a member's key" */
    it.each([MAX, OLIVE])("lets an admin rotate the key of $id", async (owner) => {
      const { app, mintKey } = await appOver();
      const { id } = await mintKey({ userId: owner.id });

      await expect(app.rotateKey(rotate(id), ADA)).resolves.toMatchObject({ apiKey: { id } });
    });
  });

  describe.each([{ closed: false }, { closed: true }])("when the switch is $closed", (state) => {
    /** @scenario "PP07d The key of a person with the right is rotated by that person alone" */
    it("refuses an admin the key of a person with the right, and lets her rotate it", async () => {
      const { app, mintKey } = await appOver(state);
      const { id, token } = await mintKey({ userId: VERA.id });

      await expect(app.rotateKey(rotate(id), ADA)).rejects.toMatchObject(OWNER_ONLY);
      expect((await app.findVerifiedToken({ token }))?.id).toBe(id);
      await expect(app.rotateKey(rotate(id), VERA)).resolves.toMatchObject({ apiKey: { id } });
    });

    /** @scenario "PP07f A key of someone suspended keeps the right it will have again" */
    it("refuses an admin the key of a person who holds the right but is suspended", async () => {
      const { app, mintKey } = await appOver(state);
      const { id, token } = await mintKey({ userId: SUE.id });

      await expect(app.rotateKey(rotate(id), ADA)).rejects.toMatchObject(OWNER_ONLY);
      expect((await app.findVerifiedToken({ token }))?.id).toBe(id);
    });

    /** @scenario "PP07g A key whose person no longer has the right is rotated as any other" */
    it.each([EVE, VIC])("lets an admin rotate the key of $id, who has it no more", async (past) => {
      const { app, mintKey } = await appOver(state);
      const { id } = await mintKey({ userId: past.id });

      await expect(app.rotateKey(rotate(id), ADA)).resolves.toMatchObject({ apiKey: { id } });
    });

    /** @scenario "PP07e An admin can always revoke a key" */
    it.each([MAX, VERA])("lets an admin revoke the key of $id", async (owner) => {
      const { app, mintKey } = await appOver(state);
      const { id, token } = await mintKey({ userId: owner.id });

      await app.revokeKey(rotate(id), ADA);

      expect(await app.findVerifiedToken({ token })).toBeNull();
    });
  });
});
