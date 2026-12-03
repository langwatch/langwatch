/**
 * A CLI login key (ADR-210) is bound to a custom role and follows its owner's live access:
 * what a command may do is the smaller of the owner's role and the login.
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */
import type { AuthzPermission } from "@langwatch/authorization";
import type { CollectedBinding } from "@langwatch/authz-contract";
import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { StubAuthzListingRepository } from "../../repositories/__tests__/support/authz-listing.stub.ts";
import { StubAuthzManagedGrantRepository } from "../../repositories/__tests__/support/authz-managed-grant.stub.ts";
import type { OrganizationRole } from "../../repositories/authz-read.repository.ts";
import { SYSTEM_API_KEY_ROLE_KIND } from "../../repositories/eventing/eventing.authz-read.mapper.ts";
import { AuthzMemoryStore } from "../../repositories/memory/authz-memory.store.ts";
import { MemoryAuthzOrganizationPolicyRepository } from "../../repositories/memory/memory.authz-organization-policy.repository.ts";
import { MemoryAuthzReadRepository } from "../../repositories/memory/memory.authz-read.repository.ts";
import { AuthzService } from "../authz.service.ts";

const ORG = "org-langwatch";
const TEAM = "team-support";
const OTHER_TEAM = "team-billing";
const PROJECT = "proj-support-agent";
const OTHER_PROJECT = "proj-billing-bot";
const OWNER_ID = "user-sam";
const LOGIN_ROLE = "cli-login";
const KEY = { type: "apiKey", id: "key-cli-login" } as const;

/** A slice of a CLI login key's default permissions; management stays off by default. */
const CLI_DEFAULT: AuthzPermission[] = [
  "traces:view",
  "evaluations:view",
  "evaluations:manage",
  "datasets:view",
  "prompts:view",
];
const WITH_MANAGEMENT: AuthzPermission[] = [...CLI_DEFAULT, "organization:manage", "team:manage"];

const project = (id: string, teamId: string) =>
  ({ type: "project", id, teamId, organizationId: ORG }) as const;
const organization = { type: "organization", id: ORG } as const;

type KeyScope = { scopeType: CollectedBinding["scopeType"]; scopeId: string };
type Binding = KeyScope & { roleKey: string };

const binding = (
  roleKey: string,
  scopeType: CollectedBinding["scopeType"],
  scopeId: string,
): Binding => ({ roleKey, scopeType, scopeId });

type Owner = { membership: OrganizationRole; bindings: Binding[] };

const OWNERS = {
  Admin: { membership: "ADMIN", bindings: [binding("admin", "ORGANIZATION", ORG)] },
  "Lite Member": { membership: "EXTERNAL", bindings: [binding("viewer", "TEAM", TEAM)] },
  Member: { membership: "MEMBER", bindings: [binding("member", "TEAM", TEAM)] },
} satisfies Record<string, Owner>;

/** Writes one live Grant head row, as the grant projection would. */
function grant({
  memory,
  principalType,
  principalId,
  roleKey,
  scopeType,
  scopeId,
}: Binding & {
  memory: AuthzMemoryStore;
  principalType: "USER" | "API_KEY";
  principalId: string;
}): void {
  const now = nowInstant();
  memory.grants.push({
    id: `grant-${memory.grants.length + 1}`,
    organizationId: ORG,
    principalType,
    principalId,
    roleKey,
    legacyRole: null,
    source: "test",
    scopeType,
    scopeId,
    token: null,
    permission: null,
    resourceKind: null,
    projectId: null,
    createdByUserId: null,
    expiresAt: null,
    maxViews: null,
    occurredAt: now,
    createdAt: now,
    revokedAt: null,
    revokedReason: null,
    updatedAt: now,
  });
}

/** The organization with two teams and projects, the owner, and his key with its login role. */
function seed({
  owner,
  loginPermissions,
  keyScope,
}: {
  owner: Owner;
  loginPermissions: AuthzPermission[];
  keyScope: KeyScope;
}): AuthzMemoryStore {
  const memory = AuthzMemoryStore.create();
  const now = nowInstant();
  for (const [teamId, projectId] of [
    [TEAM, PROJECT],
    [OTHER_TEAM, OTHER_PROJECT],
  ] as const) {
    memory.teams.push({
      id: teamId,
      organizationId: ORG,
      name: teamId,
      isPersonal: false,
      ownerUserId: null,
    });
    memory.projects.push({
      id: projectId,
      teamId,
      name: projectId,
      isPersonal: false,
      apiKey: `sk-${projectId}`,
      createdAt: now,
    });
  }
  memory.memberships.set(memory.membershipKey(ORG, OWNER_ID), {
    role: owner.membership,
    disabled: false,
    membershipStamp: `stamp-${OWNER_ID}`,
    pendingSsoGrantId: null,
    createdAt: now,
  });
  for (const ownerBinding of owner.bindings) {
    grant({ memory, principalType: "USER", principalId: OWNER_ID, ...ownerBinding });
  }
  memory.apiKeys.push({
    id: KEY.id,
    organizationId: ORG,
    name: "CLI login",
    userId: OWNER_ID,
    revokedAt: null,
  });
  memory.roleHeads.push({
    id: LOGIN_ROLE,
    organizationId: ORG,
    name: "CLI login",
    description: null,
    permissions: loginPermissions,
    kind: SYSTEM_API_KEY_ROLE_KIND,
    occurredAt: now,
    deletedAt: null,
    updatedAt: now,
  });
  grant({
    memory,
    principalType: "API_KEY",
    principalId: KEY.id,
    roleKey: `custom:${LOGIN_ROLE}`,
    ...keyScope,
  });
  return memory;
}

function authzFor({
  owner,
  loginPermissions,
  keyScope = { scopeType: "ORGANIZATION", scopeId: ORG },
}: {
  owner: Owner;
  loginPermissions: AuthzPermission[];
  keyScope?: KeyScope;
}) {
  const memory = seed({ owner, loginPermissions, keyScope });
  const authz = AuthzService.create({
    policies: MemoryAuthzOrganizationPolicyRepository.create(),
    isOnEngine: async () => true,
    repository: MemoryAuthzReadRepository.create({ memory }),
    listing: new StubAuthzListingRepository(),
    bindings: new StubAuthzManagedGrantRepository(),
  });
  return { authz, memory };
}

describe("given a CLI login key that follows its owner", () => {
  describe("when a command asks for a permission", () => {
    /** @scenario "What a command may do is the smaller of his role and the login" */
    it.each([
      { role: "Admin", login: CLI_DEFAULT, permission: "traces:view", allowed: true },
      { role: "Lite Member", login: CLI_DEFAULT, permission: "evaluations:manage", allowed: false },
      { role: "Admin", login: CLI_DEFAULT, permission: "organization:manage", allowed: false },
      { role: "Admin", login: WITH_MANAGEMENT, permission: "organization:manage", allowed: true },
    ] as const)(
      "a $role with $permission is allowed: $allowed",
      async ({ role, login, permission, allowed }) => {
        const { authz } = authzFor({ owner: OWNERS[role], loginPermissions: [...login] });
        const scope = permission.startsWith("organization:")
          ? organization
          : project(PROJECT, TEAM);

        const decision = await authz.check({ principal: KEY, permission, scope });

        expect(decision.allowed).toBe(allowed);
      },
    );
  });

  describe("when a Member's whole-organization key reads two projects", () => {
    /** @scenario "A Member's whole-organization key reaches only his teams' projects, read live" */
    it("reaches his team's project, and the other once he joins its team", async () => {
      const { authz, memory } = authzFor({ owner: OWNERS.Member, loginPermissions: CLI_DEFAULT });
      const read = (id: string, teamId: string) =>
        authz.check({ principal: KEY, permission: "traces:view", scope: project(id, teamId) });

      expect((await read(PROJECT, TEAM)).allowed).toBe(true);
      expect((await read(OTHER_PROJECT, OTHER_TEAM)).allowed).toBe(false);

      grant({
        memory,
        principalType: "USER",
        principalId: OWNER_ID,
        ...binding("member", "TEAM", OTHER_TEAM),
      });

      expect((await read(OTHER_PROJECT, OTHER_TEAM)).allowed).toBe(true);
    });
  });

  describe("when a login narrowed to one project asks for an organization permission", () => {
    /** @scenario "A login narrowed to projects can't act at organization level" */
    it("is refused though the owner is Admin", async () => {
      const { authz } = authzFor({
        owner: OWNERS.Admin,
        loginPermissions: WITH_MANAGEMENT,
        keyScope: { scopeType: "PROJECT", scopeId: PROJECT },
      });

      const atOrganization = await authz.check({
        principal: KEY,
        permission: "organization:view",
        scope: organization,
      });
      const inProject = await authz.check({
        principal: KEY,
        permission: "traces:view",
        scope: project(PROJECT, TEAM),
      });

      expect(atOrganization.allowed).toBe(false);
      expect(inProject.allowed).toBe(true);
    });
  });
});
