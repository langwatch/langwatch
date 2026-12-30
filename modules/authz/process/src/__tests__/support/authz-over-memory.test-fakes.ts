/**
 * The real authz module over its memory repositories, for a peer's suite. A suite seeds the rows
 * authz reads (organizations, teams, projects, seats and role grants) as Postgres would hold
 * them, and asks scopes and permissions through `AuthzApi`.
 */
import type { OrganizationRole } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";

import { AuthzModule, type AuthzSetup } from "../../app/authz.app.ts";
import { MemoryAuthzChannels } from "../../channels/memory/memory.authz.channels.ts";
import type { AuthzAuditRow } from "../../repositories/authz-audit-trail.repository.ts";
import {
  type AuthzMemoryGrantRow,
  AuthzMemoryStore,
} from "../../repositories/memory/authz-memory.store.ts";
import { memoryAuthzRepositoriesOver } from "../../repositories/memory/memory.authz.repositories.ts";
import { PERSONAL_PROJECT_VIEW_ACTION } from "../../services/authz-personal-project-look.service.ts";
import { PERSONAL_PROJECTS_OVERSEER_FLAG } from "../../services/authz-personal-project-switch.service.ts";

export type AuthzOverMemory = {
  authz: AuthzApi;
  /** A team in its organization, created on first mention. */
  placeTeam: (input: { teamId: string; organizationId: string }) => void;
  /** A project in its team and organization, each created on first mention. */
  placeProject: (input: { projectId: string; teamId: string; organizationId: string }) => void;
  /** A person's enabled seat in an organization, at the role named. */
  seatMember: (input: { organizationId: string; userId: string; role: OrganizationRole }) => void;
  /** A role bound to a person at a scope, as the grant projection writes it (`admin`, `member`). */
  bindRole: (input: {
    organizationId: string;
    userId: string;
    roleKey: string;
    scope: { type: AuthzMemoryGrantRow["scopeType"]; id: string };
  }) => void;
  /** Ends every role bound to a person in an organization. */
  revokeRoles: (input: { organizationId: string; userId: string }) => void;
  /** A personal project alone in its team; a null owner is one the records do not name. */
  placePersonalProject: (input: {
    projectId: string;
    teamId: string;
    organizationId: string;
    ownerUserId: string | null;
  }) => void;
  /** A custom role, bound as `custom:<roleId>`. */
  defineRole: (input: {
    organizationId: string;
    roleId: string;
    permissions: readonly string[];
  }) => void;
  /** An API key holding one role across its organization. */
  placeApiKey: (input: {
    id: string;
    organizationId: string;
    userId: string | null;
    createdByUserId: string | null;
    isSystemManaged?: boolean;
    roleKey: string;
  }) => void;
  /** Turns overseer access to an organization's personal projects on or off. */
  setOverseerAccess: (input: { organizationId: string; isOn: boolean }) => void;
  /** The rows looks inside personal projects left, oldest first. */
  personalProjectLooks: () => Pick<AuthzAuditRow, "userId" | "projectId" | "metadata">[];
  /** From now on no audit row can be written. */
  breakAuditTrail: () => void;
};

type MemorySeating = Omit<
  AuthzOverMemory,
  "authz" | "setOverseerAccess" | "personalProjectLooks" | "breakAuditTrail"
>;

/** `AuthzApi` as the authz module answers it, over one empty memory store. */
export function authzOverMemory(): AuthzOverMemory {
  const memory = AuthzMemoryStore.create();
  const channels = MemoryAuthzChannels.create();
  const repositories = memoryAuthzRepositoriesOver({ memory });
  let isAuditTrailBroken = false;
  const authz = AuthzModule.create({
    dependencies: {},
    config: {
      epochCacheEnabled: false,
      demoProjectId: undefined,
      demoProjectUserId: undefined,
      demoProjectSlug: undefined,
    },
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: createApiFixture<AuthzSetup["secrets"]>({}, "AuthzSecrets"),
    channels,
    repositories: {
      ...repositories,
      auditTrail: {
        insert: async (row) => {
          if (isAuditTrailBroken) throw new Error("the audit trail is down");
          await repositories.auditTrail.insert(row);
        },
      },
      lookRecords: {
        insertOnce: async (look) => {
          if (isAuditTrailBroken) throw new Error("the audit trail is down");
          return repositories.lookRecords.insertOnce(look);
        },
      },
    },
  });
  return {
    authz,
    ...seatingOver({ memory }),
    setOverseerAccess: ({ organizationId, isOn }) => {
      const target = { flag: PERSONAL_PROJECTS_OVERSEER_FLAG, organizationId } as const;
      if (isOn) channels.flags.release(target);
      else channels.flags.withhold(target);
    },
    personalProjectLooks: () =>
      memory.auditLogs
        .filter(({ action }) => action === PERSONAL_PROJECT_VIEW_ACTION)
        .map(({ userId, projectId, metadata }) => ({ userId, projectId, metadata })),
    breakAuditTrail: () => {
      isAuditTrailBroken = true;
    },
  };
}

/** The rows a suite seeds into the store authz reads, each parent created on first mention. */
function seatingOver({ memory }: { memory: AuthzMemoryStore }): MemorySeating {
  const placeOrganization = (organizationId: string) => {
    if (!memory.organizations.has(organizationId)) {
      memory.organizations.set(organizationId, { name: organizationId, createdAt: nowInstant() });
    }
  };
  const placeTeam = ({ teamId, organizationId }: { teamId: string; organizationId: string }) => {
    placeOrganization(organizationId);
    if (memory.teams.some((team) => team.id === teamId)) return;
    memory.teams.push({
      id: teamId,
      organizationId,
      name: teamId,
      isPersonal: false,
      ownerUserId: null,
    });
  };

  const bind = (input: Omit<Parameters<typeof seededGrant>[0], "id">) => {
    memory.grants.push(seededGrant({ id: `grant_seeded_${memory.grants.length + 1}`, ...input }));
  };

  return {
    placeTeam,
    placeProject: ({ projectId, teamId, organizationId }) => {
      placeTeam({ teamId, organizationId });
      memory.projects.push({
        id: projectId,
        teamId,
        name: projectId,
        isPersonal: false,
        apiKey: "",
        createdAt: nowInstant(),
      });
    },
    seatMember: ({ organizationId, userId, role }) => {
      placeOrganization(organizationId);
      memory.memberships.set(memory.membershipKey(organizationId, userId), {
        role,
        disabled: false,
        membershipStamp: `stamp_${organizationId}_${userId}`,
        pendingSsoGrantId: null,
        createdAt: nowInstant(),
      });
    },
    bindRole: ({ userId, ...input }) => bind({ ...input, principal: { type: "USER", id: userId } }),
    revokeRoles: ({ organizationId, userId }) => {
      for (const grant of memory.grants) {
        if (grant.organizationId === organizationId && grant.principalId === userId) {
          grant.revokedAt = nowInstant();
        }
      }
    },
    placePersonalProject: ({ projectId, teamId, organizationId, ownerUserId }) => {
      placeOrganization(organizationId);
      const personal = { isPersonal: true, ownerUserId };
      memory.teams.push({ id: teamId, organizationId, name: teamId, ...personal });
      memory.projects.push({
        id: projectId,
        teamId,
        name: projectId,
        apiKey: "",
        createdAt: nowInstant(),
        ...personal,
      });
    },
    defineRole: ({ organizationId, roleId, permissions }) => {
      const at = nowInstant();
      memory.roleHeads.push({
        id: roleId,
        organizationId,
        name: roleId,
        description: null,
        permissions: [...permissions],
        kind: "custom",
        occurredAt: at,
        updatedAt: at,
        deletedAt: null,
      });
    },
    placeApiKey: ({ roleKey, ...key }) => {
      memory.apiKeys.push({ ...key, name: key.id, revokedAt: null });
      bind({
        organizationId: key.organizationId,
        principal: { type: "API_KEY", id: key.id },
        roleKey,
        scope: { type: "ORGANIZATION", id: key.organizationId },
      });
    },
  };
}

/** A live role grant at a scope, as the grant projection writes the row. */
function seededGrant({
  id,
  organizationId,
  principal,
  roleKey,
  scope,
}: Omit<Parameters<AuthzOverMemory["bindRole"]>[0], "userId"> & {
  id: string;
  principal: { type: "USER" | "API_KEY"; id: string };
}): AuthzMemoryGrantRow {
  const at = nowInstant();
  return {
    id,
    organizationId,
    principalType: principal.type,
    principalId: principal.id,
    roleKey,
    legacyRole: null,
    source: "test",
    scopeType: scope.type,
    scopeId: scope.id,
    token: null,
    permission: null,
    resourceKind: null,
    projectId: null,
    createdByUserId: null,
    expiresAt: null,
    maxViews: null,
    occurredAt: at,
    createdAt: at,
    revokedAt: null,
    revokedReason: null,
    updatedAt: at,
  };
}
