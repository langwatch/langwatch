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
import {
  type AuthzMemoryGrantRow,
  AuthzMemoryStore,
} from "../../repositories/memory/authz-memory.store.ts";
import { memoryAuthzRepositoriesOver } from "../../repositories/memory/memory.authz.repositories.ts";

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
};

/** `AuthzApi` as the authz module answers it, over one empty memory store. */
export function authzOverMemory(): AuthzOverMemory {
  const memory = AuthzMemoryStore.create();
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
    channels: MemoryAuthzChannels.create(),
    repositories: memoryAuthzRepositoriesOver({ memory }),
  });
  return { authz, ...seatingOver({ memory }) };
}

/** The rows a suite seeds into the store authz reads, each parent created on first mention. */
function seatingOver({ memory }: { memory: AuthzMemoryStore }): Omit<AuthzOverMemory, "authz"> {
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
    bindRole: (input) => {
      memory.grants.push(seededGrant({ id: `grant_seeded_${memory.grants.length + 1}`, ...input }));
    },
  };
}

/** A live role grant to a person at a scope, as the grant projection writes the row. */
function seededGrant({
  id,
  organizationId,
  userId,
  roleKey,
  scope,
}: Parameters<AuthzOverMemory["bindRole"]>[0] & { id: string }): AuthzMemoryGrantRow {
  const at = nowInstant();
  return {
    id,
    organizationId,
    principalType: "USER",
    principalId: userId,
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
