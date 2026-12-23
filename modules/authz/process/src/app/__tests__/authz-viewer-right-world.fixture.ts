/**
 * Acme with the right to look inside personal projects as a role: the composed authz app, its
 * grants pipeline in memory and the real tRPC door, over the memory or the Postgres rows.
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 */
import { randomUUID } from "node:crypto";

import { createTrpcRuntime } from "@langwatch/api/trpc";
import {
  ledgerActorFor,
  type LedgerActor,
  PERSONAL_PROJECTS_VIEW_PERMISSION,
} from "@langwatch/authorization";
import { createTenantId, EventSourcing, type PriorEventsRead } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import { PrismaDriverAdapterService } from "@langwatch/prisma-client";
import { PrismaClient } from "@langwatch/prisma-client/generated";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { testAuthorizeDefaults, trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { nowInstant } from "@langwatch/time";
import { initTRPC } from "@trpc/server";

import {
  AUTHZ_GRANT_AGGREGATE_TYPE,
  type AuthzGrantsEvent,
} from "../../eventing/authz-grant.events.ts";
import { EventingAuthzAuditAdapter } from "../../eventing/authz-grant.subscriber.ts";
import type { AuthzRepositories } from "../../repositories/authz.repositories.ts";
import { AuthzMemoryStore } from "../../repositories/memory/authz-memory.store.ts";
import { MemoryAuthzAuditTrailRepository } from "../../repositories/memory/memory.authz-audit-trail.repository.ts";
import { PostgresAuthzRepositories } from "../../repositories/prisma/prisma.authz.repositories.ts";
import { PERSONAL_PROJECTS_OVERSEER_FLAG } from "../../services/authz-personal-project-switch.service.ts";
import { authzTrpcTransport } from "../../transport/authz.trpc.ts";
import { AuthzModule, type AuthzSetup } from "../authz.app.ts";
import { repositoriesOver } from "./authz-braid-world.fixture.ts";
import { memoryAuthzChannels } from "./authz-channels.fixture.ts";

type PersonSeed = Readonly<{ id: string; seat: "ADMIN" | "MEMBER" }>;
type RightRow = Readonly<{
  action: string;
  userId: string | null;
  targetId: string | null | undefined;
  metadata: unknown;
}>;

/** What one kind of database holds: the app's repositories, and the rows a test adds. */
type Rows = Readonly<{
  repositories: AuthzRepositories;
  organization: (input: { id: string; teamId: string }) => Promise<void>;
  person: (input: PersonSeed & { organizationId: string }) => Promise<void>;
  group: (input: { id: string; organizationId: string }) => Promise<void>;
  key: (input: { id: string; name: string; organizationId: string }) => Promise<void>;
  auditRows: (organizationId: string) => Promise<RightRow[]>;
  close: () => Promise<void>;
}>;

/** Over a store the test made itself when it seeds more than the world does. */
export function memoryRows(memory: AuthzMemoryStore = AuthzMemoryStore.create()): Rows {
  const at = nowInstant();
  return {
    repositories: repositoriesOver(memory),
    organization: async ({ id, teamId }) => {
      memory.organizations.set(id, { name: "Acme", createdAt: at });
      memory.teams.push({
        id: teamId,
        organizationId: id,
        name: "Shop",
        isPersonal: false,
        ownerUserId: null,
      });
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
    group: async ({ id, organizationId }) => {
      memory.groups.push({ id, organizationId, name: "Support", slug: id, scimSource: null });
    },
    key: async ({ id, name, organizationId }) => {
      memory.apiKeys.push({ id, name, organizationId, userId: null, revokedAt: null });
    },
    auditRows: async (organizationId) =>
      memory.auditLogs
        .filter((row) => row.organizationId === organizationId)
        .map(({ action, userId, targetId, metadata }) => ({ action, userId, targetId, metadata })),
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
    organization: async ({ id, teamId }) => {
      await prisma.organization.create({
        data: { id, name: "Acme", slug: `--test-org-${id}` },
      });
      organizationIds.push(id);
      await prisma.team.create({
        data: { id: teamId, name: "Shop", slug: teamId, organizationId: id },
      });
    },
    person: async ({ id, seat, organizationId }) => {
      await prisma.user.create({ data: { id, name: id, email: `${id}@example.com` } });
      userIds.push(id);
      await prisma.organizationUser.create({
        data: { userId: id, organizationId, role: seat, membershipStamp: `stamp_${id}` },
      });
    },
    group: async ({ id, organizationId }) => {
      await prisma.group.create({ data: { id, organizationId, name: "Support", slug: id } });
    },
    key: async ({ id, name, organizationId }) => {
      await prisma.apiKey.create({
        data: { id, name, lookupId: id, hashedSecret: "hashed", organizationId },
      });
    },
    auditRows: async (organizationId) =>
      prisma.auditLog.findMany({
        where: { organizationId },
        select: { action: true, userId: true, targetId: true, metadata: true },
        orderBy: { createdAt: "asc" },
      }),
    close: async () => {
      const inOrganization = { organizationId: { in: organizationIds } };
      await cleanupTestRows(prisma, [
        ["auditLog", inOrganization],
        ["roleBinding", inOrganization],
        ["customRole", inOrganization],
        ["grant", inOrganization],
        ["role", inOrganization],
        ["group", inOrganization],
        ["apiKey", inOrganization],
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

type DoorContext = { actor: { id: string; impersonatorId?: string } | null };

/**
 * Acme with overseer access off: Adam an admin, Mia and Vera members, a role with the right,
 * one without.
 */
export async function viewerRightWorld(
  rows: Rows,
  { epochCacheEnabled = false }: { epochCacheEnabled?: boolean } = {},
) {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const named = (name: string) => `${name}_${suffix}`;
  const ids = {
    organizationId: named("org"),
    teamId: named("team"),
    adam: named("adam"),
    mia: named("mia"),
    vera: named("vera"),
    group: named("group"),
    key: named("key"),
    otherKey: named("other_key"),
    staff: named("staff"),
    overseer: named("role_overseer"),
    reader: named("role_reader"),
  };
  const { organizationId } = ids;
  const channels = memoryAuthzChannels();
  const app = AuthzModule.create({
    dependencies: {},
    config: {
      epochCacheEnabled,
      demoProjectId: undefined,
      demoProjectUserId: undefined,
      demoProjectSlug: undefined,
    },
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: createApiFixture<AuthzSetup["secrets"]>({}, "AuthzSecrets"),
    repositories: rows.repositories,
    channels,
  });
  const eventStore = EventStoreMemory.createForTesting<AuthzGrantsEvent>();
  const eventing = new EventSourcing({ eventStore });
  const priorEvents: PriorEventsRead = async ({ tenantId, aggregateId, accepts }) => {
    const events: readonly unknown[] = await eventStore.getEvents({
      aggregateId,
      context: { tenantId: createTenantId(tenantId) },
      aggregateType: AUTHZ_GRANT_AGGREGATE_TYPE,
    });
    return events.filter(accepts);
  };
  app.connectCommands(eventing.register(app.eventingPipeline({ priorEvents })).commands);

  const trpc = initTRPC.context<DoorContext>().create();
  const router = createTrpcRuntime<DoorContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<DoorContext>({
      overrides: {
        identity: {
          caller: ({ actor }) => ({ actor: actor ? { type: "user", ...actor } : null }),
        },
        authorization: {
          forRequest: () => ({
            ...testAuthorizeDefaults,
            getDecision: (input) => app.getDecision(input),
            getProjectAnyDecision: (input) => app.getProjectAnyDecision(input),
            checkScopeLineage: (input) => app.checkScopeLineage(input),
          }),
        },
        entitlements: { holds: async () => true },
      },
    }),
  }).mount(authzTrpcTransport, () => app);

  await rows.organization({ id: organizationId, teamId: ids.teamId });
  await rows.person({ id: ids.adam, seat: "ADMIN", organizationId });
  await rows.person({ id: ids.mia, seat: "MEMBER", organizationId });
  await rows.person({ id: ids.vera, seat: "MEMBER", organizationId });
  await rows.group({ id: ids.group, organizationId });
  await rows.key({ id: ids.key, name: "Directory cleanup", organizationId });
  await rows.key({ id: ids.otherKey, name: "Reporting", organizationId });

  const seed: LedgerActor = { type: "user", id: ids.adam };
  const admins = [
    { bindingId: named("grant_adam"), principal: { userId: ids.adam } },
    { bindingId: named("grant_key"), principal: { apiKeyId: ids.key } },
  ];
  await app.attachBindings({
    organizationId,
    bindings: admins.map((admin) => ({
      ...admin,
      role: "ADMIN" as const,
      customRoleId: null,
      scopeType: "ORGANIZATION" as const,
      scopeId: organizationId,
    })),
    caller: { type: "system" },
    actor: seed,
    onDuplicate: "skip",
  });
  for (const { roleId, name, permissions } of [
    { roleId: ids.overseer, name: "Overseer", permissions: [PERSONAL_PROJECTS_VIEW_PERMISSION] },
    { roleId: ids.reader, name: "Reader", permissions: ["traces:view"] },
  ]) {
    await app.defineRole({
      organizationId,
      roleId,
      name,
      permissions: [...permissions],
      kind: "custom",
      actor: seed,
    });
  }

  const storedEventsOf = (grantId: string) =>
    eventStore.getEvents({
      aggregateId: grantId,
      context: { tenantId: createTenantId(organizationId) },
      aggregateType: AUTHZ_GRANT_AGGREGATE_TYPE,
    });

  const inOrganization = { type: "organization", id: organizationId } as const;
  const organizationFlag = (flag: Parameters<typeof channels.flags.release>[0]["flag"]) => ({
    flag,
    organizationId,
  });

  return {
    ids,
    app,
    /** The operators turn overseer access on, so Acme's admins may give the right. */
    open: () => channels.flags.release(organizationFlag(PERSONAL_PROJECTS_OVERSEER_FLAG)),
    /** The operators turn it off again. */
    close: () => channels.flags.withhold(organizationFlag(PERSONAL_PROJECTS_OVERSEER_FLAG)),
    /** The procedures as a signed-in person calls them, or a staff member signed in as them. */
    as: (userId: string, impersonatorId?: string) =>
      router.createCaller({
        actor: { id: userId, ...(impersonatorId ? { impersonatorId } : {}) },
      }),
    /** Whose request the REST door makes of an organization key with no user. */
    byKey: {
      caller: { type: "apiKey", id: ids.key } as const,
      actor: ledgerActorFor({ userId: null, apiKeyId: ids.key, fallback: "managementApi" }),
    },
    /** A grant of a role on the whole organization, as the REST and the app's doors take it. */
    grantOf: (principal: { type: "user" | "group" | "apiKey"; id: string }, roleId: string) => ({
      principal,
      roleId,
      scope: inOrganization,
    }),
    /** Everybody and everything the role with the right is given to. */
    holders: async () => {
      const bindings = await app.listManagedBindingsForOrganization({ organizationId });
      return bindings
        .filter((binding) => binding.customRoleId === ids.overseer)
        .map((binding) => binding.userId ?? binding.groupId ?? binding.apiKeyId)
        .toSorted((a, b) => String(a).localeCompare(String(b)));
    },
    mayLook: (userId: string) =>
      app
        .effectivePermissions({ principal: { type: "user", id: userId }, scope: inOrganization })
        .then((held) => held.includes(PERSONAL_PROJECTS_VIEW_PERMISSION)),
    rightRows: async () =>
      (await rows.auditRows(organizationId)).filter(({ action }) =>
        action.startsWith("personal_project."),
      ),
    auditActions: async () => (await rows.auditRows(organizationId)).map(({ action }) => action),
    /** Hands one grant's stored events to the audit subscriber again. */
    redeliver: async (grantId: string) => {
      const subscriber = app.eventingPipeline().eventSubscribers.get("auditTrail");
      if (!subscriber) throw new Error("the grant pipeline has no audit trail");
      const events = await storedEventsOf(grantId);
      for (const event of events) {
        await subscriber.handle(event, { tenantId: organizationId, aggregateId: grantId });
      }
      return events.length;
    },
    /** The rows about the right a late audit writes from one grant's events: action, role name. */
    rowsFromEvents: async (grantId: string) => {
      const memory = AuthzMemoryStore.create();
      const audit = EventingAuthzAuditAdapter.create({
        store: MemoryAuthzAuditTrailRepository.create({ memory }),
        viewerRights: rows.repositories.ledgerReads,
        findEventsRead: () => priorEvents,
      });
      for (const event of await storedEventsOf(grantId)) await audit.handler(event);
      return memory.auditLogs
        .filter(({ action }) => action.startsWith("personal_project."))
        .map(({ action, metadata }) => [action, metadata.roleName]);
    },
    stop: () => eventing.close(),
  };
}
