/**
 * Acme with Olive's personal project, an aggregate over the personal ones and braids out of hers,
 * over the memory or the Postgres rows, read as the doors read it.
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 */
import { randomUUID } from "node:crypto";

import { STAFF_READ_KEY_NAME } from "@langwatch/api-key-contract";
import type { Actor, Authorization, AuthzPermission } from "@langwatch/authorization";
import type { AuthzPrincipalRef } from "@langwatch/authz-contract";
import { createTenantId } from "@langwatch/eventing";
import { PrismaDriverAdapterService } from "@langwatch/prisma-client";
import { PrismaClient } from "@langwatch/prisma-client/generated";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { nowInstant } from "@langwatch/time";

import type { AuthzRepositories } from "../../repositories/authz.repositories.ts";
import { AuthzMemoryStore } from "../../repositories/memory/authz-memory.store.ts";
import {
  type GrantRowShape,
  SHARE_LINK_PERMISSION,
} from "../../repositories/prisma/prisma.authz-grant.mapper.ts";
import { PostgresAuthzRepositories } from "../../repositories/prisma/prisma.authz.repositories.ts";
import { PERSONAL_PROJECT_VIEW_ACTION } from "../../services/authz-personal-project-look.service.ts";
import { PERSONAL_PROJECTS_OVERSEER_FLAG } from "../../services/authz-personal-project-switch.service.ts";
import { AuthzModule, type AuthzSetup } from "../authz.app.ts";
import { repositoriesOver } from "./authz-braid-world.fixture.ts";
import { memoryAuthzChannels } from "./authz-channels.fixture.ts";

type ProjectSeed = Readonly<{
  id: string;
  /** Null for a personal project nobody is named the owner of; absent for a shared one. */
  ownerUserId?: string | null;
  kind?: "application" | "aggregate";
}>;
type KeySeed = Readonly<{
  id: string;
  name: string;
  userId: string | null;
  /** Who made it; its own user when absent. */
  createdByUserId?: string;
  isSystemManaged?: boolean;
}>;
export type LookRow = Readonly<{
  userId: string | null;
  organizationId: string | null | undefined;
  projectId: string | null | undefined;
  metadata: unknown;
}>;

/** What one kind of database holds: the app's repositories, and the rows a test adds. */
type Rows = Readonly<{
  repositories: AuthzRepositories;
  organization: (input: { id: string }) => Promise<void>;
  person: (input: {
    id: string;
    seat: "ADMIN" | "MEMBER";
    organizationId: string;
  }) => Promise<void>;
  /** A project in a team of its own, whose id is the project's with `_team` behind it. */
  project: (input: ProjectSeed & { organizationId: string }) => Promise<void>;
  key: (input: KeySeed & { organizationId: string }) => Promise<void>;
  looks: (organizationId: string) => Promise<LookRow[]>;
  close: () => Promise<void>;
}>;

const teamOf = (projectId: string) => `${projectId}_team`;

export function memoryRows(): Rows {
  const memory = AuthzMemoryStore.create();
  const at = nowInstant();
  return {
    repositories: repositoriesOver(memory),
    organization: async ({ id }) => {
      memory.organizations.set(id, { name: "Acme", createdAt: at });
    },
    person: async ({ id, seat, organizationId }) => {
      memory.users.push({ id, name: id, email: `${id}@example.com`, image: null });
      memory.memberships.set(memory.membershipKey(organizationId, id), {
        role: seat,
        disabled: false,
        membershipStamp: `stamp_${id}`,
        pendingSsoGrantId: null,
        createdAt: at,
      });
    },
    project: async ({ id, ownerUserId, kind = "application", organizationId }) => {
      const owned = { isPersonal: ownerUserId !== undefined, ownerUserId: ownerUserId ?? null };
      memory.teams.push({ id: teamOf(id), organizationId, name: id, ...owned });
      memory.projects.push({
        id,
        teamId: teamOf(id),
        name: id,
        apiKey: `key_${id}`,
        kind,
        createdAt: at,
        ...owned,
      });
    },
    key: async ({ createdByUserId, isSystemManaged = false, ...key }) => {
      memory.apiKeys.push({
        ...key,
        createdByUserId: createdByUserId ?? key.userId,
        isSystemManaged,
        revokedAt: null,
      });
    },
    looks: async (inOrganization) =>
      memory.auditLogs
        .filter(
          (row) =>
            row.organizationId === inOrganization && row.action === PERSONAL_PROJECT_VIEW_ACTION,
        )
        .map(({ userId, organizationId, projectId, metadata }) => ({
          userId,
          organizationId,
          projectId: projectId ?? null,
          metadata,
        })),
    close: async () => {},
  };
}

function postgresRows(databaseUrl: string): Rows {
  const prisma = new PrismaClient({
    adapter: PrismaDriverAdapterService.create().createOwnedAdapter(databaseUrl),
  });
  const { epoch, lineageEpochs, roleWrites, sessionVersions } = repositoriesOver(
    AuthzMemoryStore.create(),
  );
  const organizationIds: string[] = [];
  const userIds: string[] = [];
  return {
    repositories: {
      ...PostgresAuthzRepositories.create({ prisma }),
      epoch,
      lineageEpochs,
      roleWrites,
      sessionVersions,
    },
    organization: async ({ id }) => {
      await prisma.organization.create({ data: { id, name: "Acme", slug: `--test-org-${id}` } });
      organizationIds.push(id);
    },
    person: async ({ id, seat, organizationId }) => {
      await prisma.user.create({ data: { id, name: id, email: `${id}@example.com` } });
      userIds.push(id);
      await prisma.organizationUser.create({
        data: { userId: id, organizationId, role: seat, membershipStamp: `stamp_${id}` },
      });
    },
    project: async ({ id, ownerUserId, kind = "application", organizationId }) => {
      const owned = { isPersonal: ownerUserId !== undefined, ownerUserId: ownerUserId ?? null };
      const team = { id: teamOf(id), name: id, slug: teamOf(id), organizationId, ...owned };
      await prisma.team.create({ data: team });
      await prisma.project.create({
        data: {
          id,
          teamId: teamOf(id),
          name: id,
          slug: id,
          apiKey: `key_${id}`,
          kind,
          language: "python",
          framework: "openai",
          ...owned,
        },
      });
    },
    key: async ({ createdByUserId, isSystemManaged = false, ...key }) => {
      await prisma.apiKey.create({
        data: {
          ...key,
          lookupId: key.id,
          hashedSecret: "hashed",
          createdByUserId: createdByUserId ?? key.userId,
          isSystemManaged,
        },
      });
    },
    looks: (organizationId) =>
      prisma.auditLog.findMany({
        where: { organizationId, action: PERSONAL_PROJECT_VIEW_ACTION },
        select: { userId: true, organizationId: true, projectId: true, metadata: true },
        orderBy: { createdAt: "asc" },
      }),
    close: async () => {
      const inOrganization = { organizationId: { in: organizationIds } };
      await cleanupTestRows(prisma, [
        ["auditLog", inOrganization],
        ["shareLink", { project: { team: inOrganization } }],
        ["grantUsage", inOrganization],
        ["roleBinding", inOrganization],
        ["customRole", inOrganization],
        ["grant", inOrganization],
        ["role", inOrganization],
        ["apiKey", inOrganization],
        ["project", { team: inOrganization }],
        ["team", inOrganization],
        ["organizationUser", inOrganization],
        ["organization", { id: { in: organizationIds } }],
        ["user", { id: { in: userIds } }],
      ]);
      await prisma.$disconnect();
    },
  };
}

/** The integration lane's Postgres; the memory rows answer the same questions without it. */
const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
export const BACKENDS = [
  { name: "memory", skip: false, open: () => memoryRows() },
  { name: "postgres", skip: !DB_URL, open: () => postgresRows(DB_URL ?? "") },
];

/** Overseer access off, as where nobody ever set it, and on. */
export type State = "off" | "on";
const VIEWS = ["project:view", "traces:view", "analytics:view"];
const PURPOSE = { kind: "route", route: "traces.list" } as const;
const SINCE = "2026-10-01T00:00:00.000Z";

export async function personalLooksWorld(rows: Rows) {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const named = (name: string) => `${name}_${suffix}`;
  const ids = {
    organizationId: named("org"),
    olive: named("olive"),
    /** Admins; Ada holds the right as well. */
    adam: named("adam"),
    ada: named("ada"),
    /** Members: Vera holds the right alone, Mia an organization-wide role that can view. */
    vera: named("vera"),
    mia: named("mia"),
    /** Holds a direct grant on the project whose owner is not clear. */
    hugo: named("hugo"),
    staff: named("staff"),
    olives: named("project_olive"),
    adams: named("project_adam"),
    nobodys: named("project_nobody"),
    shop: named("project_shop"),
    aggregate: named("project_aggregate"),
    oliveKey: named("key_olive"),
    adamKey: named("key_adam"),
    adaKey: named("key_ada"),
    adaKeyByAdam: named("key_ada_by_adam"),
    serviceKey: named("key_service"),
    staffKey: named("key_staff"),
  };
  const { organizationId } = ids;
  const context = { aggregateId: "grant", tenantId: createTenantId(organizationId) };
  const { grantProjection } = rows.repositories;
  const { flags, ...channels } = memoryAuthzChannels();
  let isAuditLogDown = false;

  const role = async (id: string, permissions: readonly string[]) => {
    const row = { id, organizationId, name: id, description: null, permissions: [...permissions] };
    await grantProjection.append(
      { kind: "role.upsert", row: { ...row, kind: "custom", occurredAt: nowInstant() } },
      context,
    );
  };
  const grant = async (
    row: Pick<
      GrantRowShape,
      "principalType" | "principalId" | "roleKey" | "scopeType" | "scopeId"
    > &
      Partial<GrantRowShape>,
  ) => {
    const id = `grant_${randomUUID()}`;
    await grantProjection.append(
      {
        kind: "grant.upsert",
        row: {
          id,
          organizationId,
          legacyRole: null,
          source: "grants-service",
          token: null,
          permission: null,
          resourceKind: null,
          projectId: null,
          createdByUserId: null,
          expiresAt: null,
          maxViews: null,
          occurredAt: nowInstant(),
          ...row,
        },
      },
      context,
    );
    return id;
  };
  const organizationWide = (
    principalType: "USER" | "API_KEY",
    principalId: string,
    roleKey: string,
  ) =>
    grant({
      principalType,
      principalId,
      roleKey,
      scopeType: "ORGANIZATION",
      scopeId: organizationId,
    });

  await rows.organization({ id: organizationId });
  for (const id of [ids.olive, ids.vera, ids.mia, ids.hugo]) {
    await rows.person({ id, seat: "MEMBER", organizationId });
  }
  for (const id of [ids.adam, ids.ada]) await rows.person({ id, seat: "ADMIN", organizationId });
  for (const project of [
    { id: ids.olives, ownerUserId: ids.olive },
    { id: ids.adams, ownerUserId: ids.adam },
    { id: ids.nobodys, ownerUserId: null },
    { id: ids.shop },
    { id: ids.aggregate, kind: "aggregate" as const },
  ]) {
    await rows.project({ ...project, organizationId });
  }
  for (const key of [
    { id: ids.oliveKey, name: "Laptop", userId: ids.olive },
    { id: ids.adamKey, name: "Reports", userId: ids.adam },
    { id: ids.adaKey, name: "Desk", userId: ids.ada },
    { id: ids.adaKeyByAdam, name: "Handed over", userId: ids.ada, createdByUserId: ids.adam },
    { id: ids.serviceKey, name: "Pipeline", userId: null },
    { id: ids.staffKey, name: STAFF_READ_KEY_NAME, userId: null, isSystemManaged: true },
  ]) {
    await rows.key({ ...key, organizationId });
    await organizationWide("API_KEY", key.id, "admin");
  }
  await role(named("role_overseer"), ["personalProjects:view"]);
  await role(named("role_analyst"), VIEWS);
  for (const [principalId, roleKey] of [
    [ids.adam, "admin"],
    [ids.ada, "admin"],
    [ids.ada, `custom:${named("role_overseer")}`],
    [ids.vera, `custom:${named("role_overseer")}`],
    [ids.mia, `custom:${named("role_analyst")}`],
  ] as const) {
    await organizationWide("USER", principalId, roleKey);
  }
  for (const [principalId, roleKey, projectId] of [
    [ids.olive, "admin", ids.olives],
    [ids.adam, "admin", ids.adams],
    [ids.hugo, "viewer", ids.nobodys],
  ] as const) {
    await grant({
      principalType: "USER",
      principalId,
      roleKey,
      scopeType: "TEAM",
      scopeId: teamOf(projectId),
    });
  }
  for (const principalId of [ids.serviceKey, ids.staffKey]) {
    await grant({
      principalType: "API_KEY",
      principalId,
      roleKey: "viewer",
      scopeType: "TEAM",
      scopeId: teamOf(ids.nobodys),
    });
  }
  const sharedInto = (
    readerProjectId: string,
    projectId: string,
    row: Pick<GrantRowShape, "source" | "condition"> & Partial<GrantRowShape>,
  ) =>
    grant({
      principalType: "PROJECT",
      principalId: readerProjectId,
      roleKey: "project-reader",
      scopeType: "PROJECT",
      scopeId: projectId,
      ...row,
    });
  for (const projectId of [ids.olives, ids.adams, ids.nobodys]) {
    await sharedInto(ids.aggregate, projectId, {
      source: "aggregate-reconciler",
      condition: { type: "trace", from: SINCE },
    });
  }
  const braidMadeBy = (createdByUserId: string | null) =>
    sharedInto(ids.shop, ids.olives, {
      source: "braid",
      condition: { type: "span", from: SINCE },
      createdByUserId,
    });

  /** A public link to one trace of Olive's; answers the token it opens with. */
  const linkMadeBy = async (createdByUserId: string | null) => {
    const token = `token_${randomUUID()}`;
    await grant({
      principalType: "ANYONE",
      principalId: null,
      roleKey: null,
      source: "share-link",
      scopeType: "RESOURCE",
      scopeId: "trace_1",
      token,
      permission: SHARE_LINK_PERMISSION,
      resourceKind: "TRACE",
      projectId: ids.olives,
      createdByUserId,
    });
    return token;
  };

  /** Another process of the same install: its own memory of what it recorded, the same rows. */
  const startProcess = () =>
    AuthzModule.create({
      dependencies: {},
      config: {
        epochCacheEnabled: false,
        demoProjectId: undefined,
        demoProjectUserId: undefined,
        demoProjectSlug: undefined,
      },
      resources: { own: () => void 0, ownService: () => void 0 },
      secrets: createApiFixture<AuthzSetup["secrets"]>({}, "AuthzSecrets"),
      repositories: {
        ...rows.repositories,
        auditTrail: {
          insert: async (row) => {
            if (isAuditLogDown) throw new Error("the audit log is down");
            await rows.repositories.auditTrail.insert(row);
          },
        },
        lookRecords: {
          insertOnce: async (look) => {
            if (isAuditLogDown) throw new Error("the audit log is down");
            return rows.repositories.lookRecords.insertOnce(look);
          },
        },
      },
      channels: { ...channels, flags },
    });
  const app = startProcess();

  const scopeOf = (projectId: string) =>
    ({
      type: "project",
      id: projectId,
      teamId: teamOf(projectId),
      organizationId,
    }) as const;
  const mint = async ({
    asked,
    principal,
    actor,
    projectId,
    permission = "traces:view",
    apiKeyId,
  }: {
    asked: AuthzModule;
    principal: AuthzPrincipalRef;
    actor: Actor;
    projectId: string;
    permission?: AuthzPermission;
    apiKeyId?: string;
  }): Promise<Authorization> => {
    const { authorization } = await asked.authorize({
      principal,
      permission,
      scope: scopeOf(projectId),
      proof: { actor, purpose: PURPOSE, ...(apiKeyId ? { apiKeyId } : {}) },
    });
    if (!authorization) throw new Error(`no proof was minted for ${projectId}`);
    return authorization;
  };

  return {
    ids,
    app,
    startProcess,
    braidMadeBy,
    linkMadeBy,
    /** Whether a visitor with no account opens that trace by a link's token. */
    opensByLink: (token: string) =>
      app.can({
        principal: { type: "anonymous" },
        permission: "traces:view",
        scope: {
          type: "resource",
          kind: "trace",
          id: "trace_1",
          projectId: ids.olives,
          teamId: teamOf(ids.olives),
          organizationId,
          shareTokens: [token],
        },
      }),
    turn: (state: State) => {
      const target = { flag: PERSONAL_PROJECTS_OVERSEER_FLAG, organizationId } as const;
      if (state === "on") flags.release(target);
      else flags.withhold(target);
    },
    breakAuditLog: () => {
      isAuditLogDown = true;
    },
    mendAuditLog: () => {
      isAuditLogDown = false;
    },
    looks: () => rows.looks(organizationId),
    /** A page read as the app's door asks it: the decision, then the proof the read carries. */
    readAs: async (
      userId: string,
      projectId: string,
      {
        impersonatorId,
        asked = app,
        permission = "traces:view",
      }: { impersonatorId?: string; asked?: AuthzModule; permission?: AuthzPermission } = {},
    ): Promise<string[] | "refused"> => {
      const { permitted } = await asked.getDecision({
        userId,
        permission,
        scope: { tier: "project", id: projectId },
        impersonatorId: impersonatorId ?? null,
      });
      if (!permitted) return "refused";
      const proof = await mint({
        asked,
        principal: { type: "user", id: userId },
        actor: { type: "user", id: userId, ...(impersonatorId ? { impersonatorId } : {}) },
        projectId,
        permission,
      });
      return proof.grants.flatMap((each) => each.projectId ?? []);
    },
    /** A REST read by a key: a person's key is minted in their name, and names itself. */
    readByKey: async (
      key: { id: string; userId: string | null },
      projectId: string,
    ): Promise<string[] | "refused"> => {
      const isAllowed = await app.hasApiKeyPermission({
        apiKeyId: key.id,
        userId: key.userId,
        organizationId,
        scope: { type: "project", id: projectId, teamId: teamOf(projectId) },
        permission: "traces:view",
      });
      if (!isAllowed) return "refused";
      const proof = await mint({
        asked: app,
        principal: key.userId ? { type: "user", id: key.userId } : { type: "apiKey", id: key.id },
        actor: key.userId ? { type: "user", id: key.userId } : { type: "api_key", id: key.id },
        projectId,
        apiKeyId: key.id,
      });
      return proof.grants.flatMap((each) => each.projectId ?? []);
    },
    /** What an aggregate, or a braided project, may read for a person: the grants of one proof. */
    grantsFor: async (
      principal: Exclude<AuthzPrincipalRef, { type: "anonymous" }>,
      projectId: string,
      apiKeyId?: string,
    ) => {
      const actor: Actor = {
        type: principal.type === "user" ? "user" : "api_key",
        id: principal.id,
      };
      const { grants } = await mint({
        asked: app,
        principal,
        actor,
        projectId,
        ...(apiKeyId ? { apiKeyId } : {}),
      });
      return grants.filter(({ kind }) => kind === "shared");
    },
  };
}
