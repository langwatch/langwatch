/**
 * @vitest-environment node
 * The reads the grants ledger and the grant writer make answer the same way on each backend:
 * the live Grant and Role heads as the projection writes them, the directory's own grants, and
 * the offboarding transaction. The memory row always runs; Postgres joins in the integration lane.
 */
import { randomUUID } from "node:crypto";

import {
  AUTHZ_GRANTS_EVENT_VERSION_LATEST,
  GRANT_ATTACHED_EVENT_TYPE,
  GRANT_SOURCE_BRAID,
  PROJECT_READER_ROLE_KEY,
  STORED_PRINCIPAL_KIND,
} from "@langwatch/authz-contract";
import { createTenantId } from "@langwatch/eventing";
import { PrismaDriverAdapterService } from "@langwatch/prisma-client";
import { PrismaClient } from "@langwatch/prisma-client/generated";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { type Instant, Temporal, toDate } from "@langwatch/time";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { AuthzGrantProjection } from "../../eventing/authz-grant.projection.ts";
import { AuthzGrantIdentityService } from "../../services/authz-grant-identity.service.ts";
import type { AuthzRepositories } from "../authz.repositories.ts";
import { AuthzMemoryStore } from "../memory/authz-memory.store.ts";
import { MemoryAuthzGrantProjectionRepository } from "../memory/memory.authz-grant-projection.repository.ts";
import { MemoryAuthzLedgerReadRepository } from "../memory/memory.authz-ledger-read.repository.ts";
import { MemoryAuthzRevocationRepository } from "../memory/memory.authz-revocation.repository.ts";
import type { GrantRowShape, RoleRowShape } from "../prisma/prisma.authz-grant.mapper.ts";
import { grantWhereFromBindingWhere } from "../prisma/prisma.authz-ledger.mapper.ts";
import { PostgresAuthzRepositories } from "../prisma/prisma.authz.repositories.ts";

type LedgerRepositories = Pick<AuthzRepositories, "grantProjection" | "revocation" | "ledgerReads">;

type TeamInput = { personalFor?: string };

type LedgerFixture = Readonly<{
  repositories: LedgerRepositories;
  organizationId: string;
  user: () => Promise<string>;
  isMember: (userId: string) => Promise<boolean>;
  team: (input?: TeamInput) => Promise<string>;
  teamMember: (input: { teamId: string; userId: string }) => Promise<void>;
  group: (input: { memberIds: readonly string[] }) => Promise<string>;
  apiKey: (input: { userId: string; revoked?: boolean }) => Promise<string>;
  invite: (email: string) => Promise<void>;
  /** Turns the member into an EXTERNAL with a view-only custom role on a team binding. */
  viewOnlyExternal: (input: { userId: string; teamId: string }) => Promise<void>;
  close: () => Promise<void>;
}>;

const id = (prefix: string) => `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const at = (ms: number): Instant => Temporal.Instant.fromEpochMilliseconds(ms);
const T0 = 1_760_000_000_000;
const CONTEXT = { aggregateId: "grant", tenantId: createTenantId("org_contract") };

function memoryLedgerFixture(): LedgerFixture {
  const memory = AuthzMemoryStore.create();
  const organizationId = id("org");
  memory.organizations.set(organizationId, { name: "Ledger", createdAt: at(T0) });

  return {
    repositories: {
      grantProjection: MemoryAuthzGrantProjectionRepository.create({ memory }),
      revocation: MemoryAuthzRevocationRepository.create({ memory }),
      ledgerReads: MemoryAuthzLedgerReadRepository.create({ memory }),
    },
    organizationId,
    user: async () => {
      const userId = id("user");
      memory.users.push({
        id: userId,
        name: "Leaver",
        email: `${userId}@example.com`,
        image: null,
      });
      memory.memberships.set(memory.membershipKey(organizationId, userId), {
        role: "MEMBER",
        disabled: false,
        membershipStamp: `stamp_${userId}`,
        pendingSsoGrantId: null,
        createdAt: at(T0),
      });
      return userId;
    },
    isMember: async (userId) => memory.isMember(organizationId, userId),
    team: async ({ personalFor }: TeamInput = {}) => {
      const teamId = id("team");
      memory.teams.push({
        id: teamId,
        organizationId,
        name: teamId,
        isPersonal: personalFor !== undefined,
        ownerUserId: personalFor ?? null,
      });
      return teamId;
    },
    teamMember: async ({ teamId, userId }) => {
      memory.teamMemberships.push({
        teamId,
        userId,
        role: "MEMBER",
        assignedRoleId: null,
        createdAt: at(T0),
      });
    },
    group: async ({ memberIds }) => {
      const groupId = id("group");
      memory.groups.push({
        id: groupId,
        organizationId,
        name: "G",
        slug: groupId,
        scimSource: null,
      });
      for (const userId of memberIds) memory.groupMemberships.push({ userId, groupId });
      return groupId;
    },
    apiKey: async ({ userId, revoked = false }) => {
      const apiKeyId = id("apikey");
      memory.apiKeys.push({
        id: apiKeyId,
        organizationId,
        name: apiKeyId,
        userId,
        revokedAt: revoked ? at(T0) : null,
      });
      return apiKeyId;
    },
    invite: async (email) => {
      memory.organizationInvites.push({ organizationId, email, status: "PENDING" });
    },
    viewOnlyExternal: async ({ userId, teamId }) => {
      const key = memory.membershipKey(organizationId, userId);
      const membership = memory.memberships.get(key);
      if (membership) memory.memberships.set(key, { ...membership, role: "EXTERNAL" });
      const customRoleId = id("role");
      memory.roles.push({
        id: customRoleId,
        organizationId,
        name: customRoleId,
        description: null,
        kind: "custom",
        permissions: ["traces:view"],
        createdAt: at(T0),
      });
      memory.bindings.push({
        id: id("binding"),
        organizationId,
        userId,
        groupId: null,
        apiKeyId: null,
        role: "CUSTOM",
        customRoleId,
        scopeType: "TEAM",
        scopeId: teamId,
        createdAt: at(T0),
      });
    },
    close: async () => {},
  };
}

/** The integration lane's Postgres; the unit lane never sets it, so the row is skipped there. */
const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
let prisma: PrismaClient | undefined;

async function postgresLedgerFixture(): Promise<LedgerFixture> {
  prisma ??= new PrismaClient({
    adapter: PrismaDriverAdapterService.create().create(DB_URL ?? "").adapter,
  });
  const database = prisma;
  const organizationId = (
    await database.organization.create({
      data: { name: "Ledger", slug: `--test-org-${id("ledger")}`, createdAt: toDate(at(T0)) },
    })
  ).id;
  const userIds: string[] = [];
  const teamIds: string[] = [];
  const inOrganization = { organizationId };

  return {
    repositories: PostgresAuthzRepositories.create({ prisma: database }),
    organizationId,
    user: async () => {
      const userId = id("user");
      await database.user.create({
        data: { id: userId, name: "Leaver", email: `${userId}@example.com` },
      });
      userIds.push(userId);
      await database.organizationUser.create({
        data: { userId, organizationId, role: "MEMBER", membershipStamp: `stamp_${userId}` },
      });
      return userId;
    },
    isMember: async (userId) =>
      (await database.organizationUser.count({ where: { userId, organizationId } })) > 0,
    team: async ({ personalFor }: TeamInput = {}) => {
      const teamId = id("team");
      await database.team.create({
        data: {
          id: teamId,
          name: teamId,
          slug: teamId,
          organizationId,
          isPersonal: personalFor !== undefined,
          ownerUserId: personalFor ?? null,
        },
      });
      teamIds.push(teamId);
      return teamId;
    },
    teamMember: async ({ teamId, userId }) => {
      await database.teamUser.create({ data: { teamId, userId, role: "MEMBER" } });
    },
    group: async ({ memberIds }) => {
      const groupId = id("group");
      await database.group.create({
        data: { id: groupId, organizationId, name: "G", slug: groupId },
      });
      for (const userId of memberIds) {
        await database.groupMembership.create({ data: { userId, groupId } });
      }
      return groupId;
    },
    apiKey: async ({ userId, revoked = false }) => {
      const apiKeyId = id("apikey");
      await database.apiKey.create({
        data: {
          id: apiKeyId,
          name: apiKeyId,
          lookupId: apiKeyId,
          hashedSecret: "hashed",
          organizationId,
          userId,
          revokedAt: revoked ? toDate(at(T0)) : null,
        },
      });
      return apiKeyId;
    },
    invite: async (email) => {
      await database.organizationInvite.create({
        data: { email, inviteCode: id("invite"), organizationId, teamIds: "", role: "MEMBER" },
      });
    },
    viewOnlyExternal: async ({ userId, teamId }) => {
      await database.organizationUser.update({
        where: { userId_organizationId: { userId, organizationId } },
        data: { role: "EXTERNAL" },
      });
      const customRole = await database.customRole.create({
        data: { organizationId, name: id("role"), permissions: ["traces:view"] },
      });
      await database.roleBinding.create({
        data: {
          organizationId,
          userId,
          role: "CUSTOM",
          customRoleId: customRole.id,
          scopeType: "TEAM",
          scopeId: teamId,
        },
      });
    },
    close: async () => {
      await cleanupTestRows(database, [
        ["organizationInvite", inOrganization],
        ["teamUser", { teamId: { in: teamIds } }],
        ["roleBinding", inOrganization],
        ["customRole", inOrganization],
        ["grant", inOrganization],
        ["role", inOrganization],
        ["groupMembership", { userId: { in: userIds } }],
        ["group", inOrganization],
        ["apiKey", inOrganization],
        ["team", inOrganization],
        ["organizationUser", inOrganization],
        ["organization", { id: organizationId }],
        ["user", { id: { in: userIds } }],
      ]);
    },
  };
}

const backends = [
  { name: "memory", skip: false, open: async () => memoryLedgerFixture() },
  { name: "postgres", skip: !DB_URL, open: postgresLedgerFixture },
];

afterAll(async () => {
  await prisma?.$disconnect();
});

type GrantInput = Partial<GrantRowShape> & Pick<GrantRowShape, "organizationId" | "principalId">;

function grantRow(input: GrantInput): GrantRowShape {
  return {
    id: id("grant"),
    principalType: "USER",
    roleKey: "member",
    legacyRole: null,
    source: "grants-service",
    scopeType: "ORGANIZATION",
    scopeId: input.organizationId,
    token: null,
    permission: null,
    resourceKind: null,
    projectId: null,
    createdByUserId: null,
    expiresAt: null,
    maxViews: null,
    condition: null,
    occurredAt: at(T0),
    ...input,
  };
}

const identityOf = (row: GrantRowShape) => ({
  principalType: row.principalType,
  principalId: row.principalId ?? "",
  roleKey: row.roleKey ?? "",
  scopeType: row.scopeType,
  scopeId: row.scopeId,
});

const attach = (fixture: LedgerFixture, row: GrantRowShape) =>
  fixture.repositories.grantProjection.append({ kind: "grant.upsert", row }, CONTEXT);
const defineRole = (fixture: LedgerFixture, row: RoleRowShape) =>
  fixture.repositories.grantProjection.append({ kind: "role.upsert", row }, CONTEXT);
const revoke = (fixture: LedgerFixture, grantIds: string[], revokedAt = at(T0 + 50_000)) =>
  fixture.repositories.revocation.enforceGrantRevocation({
    organizationId: fixture.organizationId,
    grantIds,
    reason: "revocation",
    revokedAt,
  });

/** Opens one fixture per test on this backend and closes it after. */
function openPerTest(backend: (typeof backends)[number]): () => Promise<LedgerFixture> {
  let opened: LedgerFixture | undefined;
  afterEach(async () => {
    await opened?.close();
    opened = undefined;
  });
  return async () => {
    opened = await backend.open();
    return opened;
  };
}

describe.each(backends)("given the ledger reads on the $name backend", (backend) => {
  const open = openPerTest(backend);

  describe.skipIf(backend.skip)("when a writer resolves a deterministic grant id", () => {
    const keyFact = (organizationId: string) => ({
      organizationId,
      principal: { type: "apiKey" as const, id: "key_legacy" },
      scope: { type: "ORGANIZATION" as const, id: organizationId },
      occurredAtMs: T0,
    });
    const keyGrant = ({ id, organizationId }: { id: string; organizationId: string }) =>
      grantRow({
        id,
        organizationId,
        principalType: "API_KEY",
        principalId: "key_legacy",
        roleKey: "admin",
      });

    it("answers a revoked grant's legacy id, so the re-mint folds onto it and access stays ended", async () => {
      const fixture = await open();
      const { organizationId, repositories } = fixture;
      const fact = keyFact(organizationId);
      const { legacy } = AuthzGrantIdentityService.deriveGrantIdCandidates(fact);
      const held = keyGrant({ id: legacy, organizationId });
      await attach(fixture, held);
      await revoke(fixture, [legacy]);

      const resolved = await AuthzGrantIdentityService.create({
        grants: repositories.ledgerReads,
      }).resolveGrantId(fact);
      await attach(fixture, keyGrant({ id: resolved, organizationId }));

      expect(resolved).toBe(legacy);
      expect(
        await repositories.ledgerReads.findLiveGrantsByIdentity({
          organizationId,
          identities: [identityOf(held)],
        }),
      ).toEqual([]);
    });

    it("answers v2 for a new grant, then the same id once it is stored", async () => {
      const fixture = await open();
      const { organizationId, repositories } = fixture;
      const fact = keyFact(organizationId);
      const grantIdentity = AuthzGrantIdentityService.create({ grants: repositories.ledgerReads });

      const first = await grantIdentity.resolveGrantId(fact);
      await attach(fixture, keyGrant({ id: first, organizationId }));
      const second = await grantIdentity.resolveGrantId(fact);
      await attach(fixture, keyGrant({ id: second, organizationId }));

      expect(first).toBe(AuthzGrantIdentityService.deriveGrantIdCandidates(fact).v2);
      expect(second).toBe(first);
      expect(
        await repositories.ledgerReads.findStoredGrantIds({ organizationId, grantIds: [first] }),
      ).toEqual([first]);
    });
  });

  describe.skipIf(backend.skip)("when the read-your-writes hold polls the Grant head", () => {
    it("sees a landed grant by id and identity, and nothing of a revoked one", async () => {
      const fixture = await open();
      const { organizationId, repositories } = fixture;
      const { ledgerReads } = repositories;
      const userId = await fixture.user();
      const live = grantRow({ organizationId, principalId: userId, occurredAt: at(T0 + 1_000) });
      const gone = grantRow({ organizationId, principalId: userId, roleKey: "admin" });
      await attach(fixture, live);
      await attach(fixture, gone);
      await revoke(fixture, [gone.id]);

      const landed = [live, gone].map((row) => ({ id: row.id, ...identityOf(row) }));
      expect(
        await ledgerReads.countLandedGrants({
          organizationId,
          grants: landed,
          occurredSince: at(T0),
        }),
      ).toBe(1);
      expect(
        await ledgerReads.countLandedGrants({
          organizationId,
          grants: landed,
          occurredSince: at(T0 + 2_000),
        }),
      ).toBe(0);
      expect(
        (
          await ledgerReads.findLiveGrantsByIdentity({
            organizationId,
            identities: [identityOf(live), identityOf(gone)],
          })
        ).map((row) => row.id),
      ).toEqual([live.id]);
      expect(await ledgerReads.findLiveGrant({ grantId: live.id })).toEqual(live);
      expect(await ledgerReads.findLiveGrant({ grantId: gone.id, organizationId })).toBeNull();
      expect(await ledgerReads.findLiveGrantRoleKey({ grantId: live.id, organizationId })).toEqual({
        roleKey: "member",
      });
      expect(
        await ledgerReads.findLiveGrantRoleKey({ grantId: live.id, organizationId: id("org") }),
      ).toBeNull();
    });

    it("lists a reader's shared reads with their window, and a window that no longer parses as null", async () => {
      const fixture = await open();
      const { organizationId, repositories } = fixture;
      const readerProjectId = id("project");
      const sharedRead = (input: { scopeId: string; condition: unknown }) =>
        grantRow({
          organizationId,
          principalType: STORED_PRINCIPAL_KIND.project,
          principalId: readerProjectId,
          roleKey: PROJECT_READER_ROLE_KEY,
          scopeType: "PROJECT",
          ...input,
        });
      const condition = { type: "trace", from: "1970-01-01T00:00:00Z" };
      const windowed = sharedRead({ scopeId: "member_a", condition });
      const malformed = sharedRead({ scopeId: "member_b", condition: { type: "not-a-store" } });
      await attach(fixture, windowed);
      await attach(fixture, malformed);

      expect(
        await repositories.ledgerReads.findLiveSharedProjectGrants({
          organizationId,
          readerProjectId,
        }),
      ).toEqual([
        { grantId: windowed.id, memberProjectId: "member_a", condition },
        { grantId: malformed.id, memberProjectId: "member_b", condition: null },
      ]);
    });

    /** @scenario "Replaying the grant events rebuilds which braid each change replaced" */
    it("reads the braid a change replaced from the fold, and none on a braid attached before", async () => {
      const fixture = await open();
      const { organizationId, repositories } = fixture;
      const ownerProjectId = id("project");
      const readerProjectId = id("project");
      const projection = AuthzGrantProjection.create(repositories.grantProjection);
      const replay = (input: { grantId: string; occurredAt: number; replacesGrantId?: string }) =>
        repositories.grantProjection.append(
          projection.map({
            id: `event_${input.grantId}`,
            aggregateId: input.grantId,
            aggregateType: "authz_grant",
            tenantId: createTenantId(organizationId),
            createdAt: input.occurredAt,
            occurredAt: input.occurredAt,
            version: AUTHZ_GRANTS_EVENT_VERSION_LATEST,
            type: GRANT_ATTACHED_EVENT_TYPE,
            data: {
              grantId: input.grantId,
              principal: { type: "project", id: readerProjectId },
              roleKey: PROJECT_READER_ROLE_KEY,
              scope: { type: "PROJECT", id: ownerProjectId },
              condition: { type: "span", from: "2026-10-01T00:00:00Z" },
              source: GRANT_SOURCE_BRAID,
              actor: { type: "user", id: "user_ana" },
              ...(input.replacesGrantId === undefined
                ? {}
                : { replacesGrantId: input.replacesGrantId }),
            },
          }),
          CONTEXT,
        );
      const older = id("grant");
      const changed = id("grant");
      await replay({ grantId: older, occurredAt: T0 });
      await replay({ grantId: changed, occurredAt: T0 + 1, replacesGrantId: older });

      const braids = await repositories.ledgerReads.findBraids({
        organizationId,
        projectId: readerProjectId,
      });

      expect(
        braids.map(({ grantId, replacesGrantId, isReplaced }) => ({
          grantId,
          replacesGrantId,
          isReplaced,
        })),
      ).toEqual([
        { grantId: older, replacesGrantId: null, isReplaced: true },
        { grantId: changed, replacesGrantId: older, isReplaced: false },
      ]);
    });

    /** @scenario "The aggregate reconciler never revokes or reattaches a braid" */
    it("leaves a braid out of a reader's shared reads, so the aggregate reconciler never touches one", async () => {
      const fixture = await open();
      const { organizationId, repositories } = fixture;
      const readerProjectId = id("project");
      const sharedRead = (input: { scopeId: string; source: string }) =>
        grantRow({
          organizationId,
          principalType: STORED_PRINCIPAL_KIND.project,
          principalId: readerProjectId,
          roleKey: PROJECT_READER_ROLE_KEY,
          scopeType: "PROJECT",
          condition: { type: "trace" },
          ...input,
        });
      const aggregate = sharedRead({ scopeId: "member_a", source: "aggregate-reconciler" });
      const braid = sharedRead({ scopeId: "member_b", source: "braid" });
      await attach(fixture, aggregate);
      await attach(fixture, braid);

      expect(
        await repositories.ledgerReads.findLiveSharedProjectGrants({
          organizationId,
          readerProjectId,
        }),
      ).toEqual([
        { grantId: aggregate.id, memberProjectId: "member_a", condition: { type: "trace" } },
      ]);
    });

    it("confirms a resource grant only in its own project", async () => {
      const fixture = await open();
      const { organizationId, repositories } = fixture;
      const projectId = id("project");
      const link = grantRow({
        organizationId,
        principalType: "ANYONE",
        principalId: null,
        roleKey: null,
        scopeType: "RESOURCE",
        scopeId: id("trace"),
        token: id("token"),
        permission: "traces:share",
        resourceKind: "TRACE",
        projectId,
      });
      await attach(fixture, link);

      const asked = { grantId: link.id, organizationId, scopeType: "RESOURCE" as const };
      expect(await repositories.ledgerReads.hasLiveGrant({ ...asked, projectId })).toBe(true);
      expect(await repositories.ledgerReads.hasLiveGrant({ ...asked, projectId: id("p") })).toBe(
        false,
      );
      expect(await repositories.ledgerReads.hasLiveGrant({ ...asked, scopeType: "PLATFORM" })).toBe(
        false,
      );
    });
  });

  describe.skipIf(backend.skip)("when a compat filter names the grants to revoke", () => {
    it("answers the live non-platform grants the translated filter matches", async () => {
      const fixture = await open();
      const { organizationId, repositories } = fixture;
      const userId = await fixture.user();
      const roleIds = [id("role"), id("role")];
      const custom = roleIds.map((roleId) =>
        grantRow({ organizationId, principalId: userId, roleKey: `custom:${roleId}` }),
      );
      const member = grantRow({ organizationId, principalId: userId });
      for (const row of [...custom, member]) await attach(fixture, row);
      await revoke(fixture, [custom[1]!.id]);

      const translation = grantWhereFromBindingWhere(
        { userId, customRoleId: { in: roleIds } },
        organizationId,
      );
      if (translation.kind !== "translated") throw new Error("the filter did not translate");

      expect(await repositories.ledgerReads.findLiveGrantIds({ where: translation.where })).toEqual(
        [custom[0]!.id],
      );
    });
  });

  describe.skipIf(backend.skip)("when a role definition is polled", () => {
    it("reads a live role in its organization, and nothing once it is deleted", async () => {
      const fixture = await open();
      const { organizationId, repositories } = fixture;
      const { ledgerReads } = repositories;
      const kept: RoleRowShape = {
        id: id("role"),
        organizationId,
        name: "Reviewer",
        description: "Reads traces",
        permissions: ["traces:view", "traces:share"],
        kind: "custom",
        occurredAt: at(T0),
      };
      const dropped: RoleRowShape = { ...kept, id: id("role"), name: "Gone" };
      await defineRole(fixture, kept);
      await defineRole(fixture, dropped);
      await fixture.repositories.grantProjection.append(
        { kind: "role.delete", roleId: dropped.id, occurredAt: at(T0 + 1_000) },
        CONTEXT,
      );

      expect(await ledgerReads.findLiveRole({ roleId: kept.id, organizationId })).toEqual({
        name: "Reviewer",
        description: "Reads traces",
        permissions: ["traces:view", "traces:share"],
      });
      expect(await ledgerReads.hasLiveRole({ roleId: kept.id, organizationId })).toBe(true);
      expect(await ledgerReads.hasLiveRole({ roleId: dropped.id, organizationId })).toBe(false);
      expect(await ledgerReads.findLiveRole({ roleId: kept.id, organizationId: id("org") })).toBe(
        null,
      );
      expect(await ledgerReads.findLiveCustomRole({ roleId: kept.id })).toEqual({
        organizationId,
        permissions: ["traces:view", "traces:share"],
      });
      expect(await ledgerReads.findLiveCustomRole({ roleId: dropped.id })).toBeNull();
    });
  });

  describe.skipIf(backend.skip)(
    "when the audit trail names an ended grant, its role and a key",
    () => {
      /** @scenario PP30 Giving and taking the right each leave a row */
      it("answers a revoked grant, a deleted role and a revoked key, in their organization alone", async () => {
        const fixture = await open();
        const { organizationId, repositories } = fixture;
        const { ledgerReads } = repositories;
        const elsewhere = id("org");
        const role: RoleRowShape = {
          id: id("role"),
          organizationId,
          name: "Reviewer",
          description: null,
          permissions: ["traces:view"],
          kind: "custom",
          occurredAt: at(T0),
        };
        await defineRole(fixture, role);
        const holder = await fixture.user();
        const roleKey = `custom:${role.id}`;
        const grant = grantRow({ organizationId, principalId: holder, roleKey });
        await attach(fixture, grant);
        await repositories.grantProjection.append(
          {
            kind: "grant.revoke",
            organizationId,
            grantId: grant.id,
            reason: null,
            occurredAt: at(T0 + 50_000),
          },
          CONTEXT,
        );
        await repositories.grantProjection.append(
          { kind: "role.delete", roleId: role.id, occurredAt: at(T0 + 60_000) },
          CONTEXT,
        );
        const apiKeyId = await fixture.apiKey({ userId: holder, revoked: true });
        const roleIds = [role.id, id("role")];

        expect(await ledgerReads.findStoredGrant({ grantId: grant.id, organizationId })).toEqual({
          principalType: "USER",
          principalId: holder,
          roleKey,
          scopeType: "ORGANIZATION",
        });
        expect(await ledgerReads.findStoredRoles({ roleIds, organizationId })).toEqual([
          { id: role.id, name: "Reviewer", permissions: ["traces:view"] },
        ]);
        expect(await ledgerReads.findApiKeyName({ apiKeyId, organizationId })).toBe(apiKeyId);

        const there = { organizationId: elsewhere };
        expect(await ledgerReads.findStoredGrant({ grantId: grant.id, ...there })).toBeNull();
        expect(await ledgerReads.findStoredRoles({ roleIds, ...there })).toEqual([]);
        expect(await ledgerReads.findApiKeyName({ apiKeyId, ...there })).toBeNull();
      });
    },
  );

  describe.skipIf(backend.skip)("when it is asked whether a role's writes have landed", () => {
    /** @scenario "PP28j A role on its way to somebody counts as held" */
    it("tells when each head was last written, whether it ended, and its role or whose it is", async () => {
      const fixture = await open();
      const { organizationId, repositories } = fixture;
      const { grantProjection, ledgerReads } = repositories;
      const holder = await fixture.user();
      const role: RoleRowShape = {
        id: id("role"),
        organizationId,
        name: id("name"),
        description: null,
        permissions: ["traces:view"],
        kind: "custom",
        occurredAt: at(T0),
      };
      await defineRole(fixture, role);
      const roleKey = `custom:${role.id}`;
      const live = grantRow({ organizationId, principalId: holder, roleKey });
      const gone = grantRow({ organizationId, principalId: holder, roleKey });
      await attach(fixture, live);
      await attach(fixture, gone);
      const revokedAt = at(T0 + 1_000);
      await grantProjection.append(
        {
          kind: "grant.revoke",
          organizationId,
          grantId: gone.id,
          reason: null,
          occurredAt: revokedAt,
        },
        CONTEXT,
      );

      const heads = await ledgerReads.findGrantHeads({
        organizationId,
        grantIds: [live.id, gone.id, id("grant")],
      });

      expect(new Map(heads.map((head) => [head.id, [head.roleKey, head.isEnded]]))).toEqual(
        new Map([
          [live.id, [roleKey, false]],
          [gone.id, [roleKey, true]],
        ]),
      );
      const [roleHead, ...others] = await ledgerReads.findRoleHeads({
        organizationId,
        roleIds: [role.id, id("role")],
      });
      expect(others).toEqual([]);
      expect(roleHead).toMatchObject({ id: role.id, kind: "custom", isEnded: false });
      expect(roleHead?.occurredAt.epochMilliseconds).toBe(T0);
      // The old binding row each live grant keeps is that grant, not one still to import.
      expect(
        await ledgerReads.findUnimportedBindingIds({ organizationId, customRoleId: role.id }),
      ).toEqual([]);
    });
  });

  describe.skipIf(backend.skip)("when the directory's own grants are asked for", () => {
    it("names only scim organization grants, live for the ids and both orderings for history", async () => {
      const fixture = await open();
      const { organizationId, repositories } = fixture;
      const [first, second] = [await fixture.user(), await fixture.user()];
      const scim = (principalId: string) =>
        grantRow({ organizationId, principalId, source: "scim" });
      const older = scim(first);
      const newer = scim(second);
      const byHand = grantRow({ organizationId, principalId: first });
      await attach(fixture, older);
      await attach(fixture, byHand);
      // createdAt is the insert's own clock: a tick apart, so "newest" names one row.
      await new Promise((resolve) => setTimeout(resolve, 5));
      await attach(fixture, newer);
      await revoke(fixture, [older.id]);

      expect(
        await repositories.ledgerReads.findDirectoryGrantIds({
          organizationId,
          userIds: [first, second],
        }),
      ).toEqual([newer.id]);
      const history = await repositories.ledgerReads.findDirectoryGrantHistory({
        organizationId,
        limit: 5,
      });
      expect(history.attached.map((row) => row.id)).toEqual([newer.id, older.id]);
      expect(history.removed.map((row) => [row.id, row.principalId])).toEqual([[older.id, first]]);
      expect(history.removed[0]?.revokedAt?.epochMilliseconds).toBe(T0 + 50_000);
    });
  });

  describe.skipIf(backend.skip)("when a leaver's keys and personal teams are listed", () => {
    it("answers the live keys and the teams they own, nobody else's", async () => {
      const fixture = await open();
      const { organizationId, repositories } = fixture;
      const [leaver, colleague] = [await fixture.user(), await fixture.user()];
      const kept = await fixture.apiKey({ userId: leaver });
      await fixture.apiKey({ userId: leaver, revoked: true });
      await fixture.apiKey({ userId: colleague });
      const personal = await fixture.team({ personalFor: leaver });
      await fixture.team({ personalFor: colleague });
      await fixture.team();

      expect(
        await repositories.ledgerReads.findOwnedApiKeys({ userId: leaver, organizationId }),
      ).toEqual([{ id: kept, name: kept }]);
      expect(
        await repositories.ledgerReads.findPersonalTeams({ userId: leaver, organizationId }),
      ).toEqual([{ id: personal, name: personal }]);
    });
  });

  describe.skipIf(backend.skip)("when a member is offboarded", () => {
    /** @scenario "Offboarding records whether the person held a full seat" */
    it("ends the seat, hands over the live grant ids and clears the legacy rows", async () => {
      const fixture = await open();
      const { organizationId, repositories } = fixture;
      const leaver = await fixture.user();
      const held = grantRow({ organizationId, principalId: leaver });
      await attach(fixture, held);
      const teamId = await fixture.team();
      await fixture.teamMember({ teamId, userId: leaver });
      await fixture.group({ memberIds: [leaver] });
      await fixture.invite(`${leaver}@example.com`);
      const handedOver: string[][] = [];

      const counts = await repositories.ledgerReads.offboardUser({
        userId: leaver,
        organizationId,
        revoke: async (grantIds) => {
          handedOver.push(grantIds);
          await revoke(fixture, grantIds);
        },
        prove: async () => {},
      });

      expect(handedOver).toEqual([[held.id]]);
      expect(counts).toEqual({
        groupMemberships: 1,
        legacyTeamMemberships: 1,
        pendingInvites: 1,
        organizationMembership: true,
        heldFullSeat: true,
      });
      expect(await fixture.isMember(leaver)).toBe(false);
    });

    /** @scenario "Offboarding records whether the person held a full seat" */
    it("reports no full seat for an external whose team roles only view", async () => {
      const fixture = await open();
      const { organizationId, repositories } = fixture;
      const leaver = await fixture.user();
      const teamId = await fixture.team();
      await fixture.viewOnlyExternal({ userId: leaver, teamId });

      const counts = await repositories.ledgerReads.offboardUser({
        userId: leaver,
        organizationId,
        revoke: async () => {},
        prove: async () => {},
      });

      expect(counts).toMatchObject({ organizationMembership: true, heldFullSeat: false });
    });

    it("keeps the seat when a live grant survives the revoke", async () => {
      const fixture = await open();
      const { organizationId, repositories } = fixture;
      const leaver = await fixture.user();
      await attach(fixture, grantRow({ organizationId, principalId: leaver }));

      await expect(
        repositories.ledgerReads.offboardUser({
          userId: leaver,
          organizationId,
          revoke: async () => {},
          prove: async () => {},
        }),
      ).rejects.toMatchObject({ code: "offboard_incomplete" });
      expect(await fixture.isMember(leaver)).toBe(true);
    });
  });
});
