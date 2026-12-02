/**
 * A CLI login key (ADR-210) is bound to a custom role and follows its owner's live access:
 * what a command may do is the smaller of the owner's role and the login.
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */
import type { AuthzPermission } from "@langwatch/authorization";
import type { CollectedBinding } from "@langwatch/authz-contract";
import { describe, expect, it, vi } from "vitest";

import { StubAuthzListingRepository } from "../../repositories/__tests__/support/authz-listing.stub.ts";
import { StubAuthzManagedGrantRepository } from "../../repositories/__tests__/support/authz-managed-grant.stub.ts";
import { makeReader } from "../../repositories/__tests__/support/authz-read.stub.ts";
import type { OrganizationRole } from "../../repositories/authz-read.repository.ts";
import { MemoryAuthzOrganizationPolicyRepository } from "../../repositories/memory/memory.authz-organization-policy.repository.ts";
import { AuthzService } from "../authz.service.ts";

const ORG = "org-langwatch";
const TEAM = "team-support";
const OTHER_TEAM = "team-billing";
const PROJECT = "proj-support-agent";
const OTHER_PROJECT = "proj-billing-bot";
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

const binding = (
  roleKey: CollectedBinding["roleKey"],
  scopeType: CollectedBinding["scopeType"],
  scopeId: string,
): CollectedBinding => ({ roleKey, scopeType, scopeId, viaGroupId: null });

type Owner = { membership: OrganizationRole; bindings: CollectedBinding[] };

const OWNERS = {
  Admin: { membership: "ADMIN", bindings: [binding("admin", "ORGANIZATION", ORG)] },
  "Lite Member": { membership: "EXTERNAL", bindings: [binding("viewer", "TEAM", TEAM)] },
  Member: { membership: "MEMBER", bindings: [binding("member", "TEAM", TEAM)] },
} satisfies Record<string, Owner>;

function authzFor({
  owner,
  loginPermissions,
  keyScope = { scopeType: "ORGANIZATION", scopeId: ORG },
}: {
  owner: Owner;
  loginPermissions: AuthzPermission[];
  keyScope?: { scopeType: CollectedBinding["scopeType"]; scopeId: string };
}) {
  const reader = makeReader({
    findApiKeyOwner: vi.fn().mockResolvedValue({ userId: "user-rogerio" }),
    findApiKeyBindings: vi
      .fn()
      .mockResolvedValue([binding("custom:cli-login", keyScope.scopeType, keyScope.scopeId)]),
    findOrganizationMembership: vi
      .fn()
      .mockImplementation(async () => ({ role: owner.membership, disabled: false })),
    findUserBindings: vi.fn().mockImplementation(async () => owner.bindings),
    findCustomRolePermissions: vi
      .fn()
      .mockImplementation(async ({ customRoleIds }: { customRoleIds: readonly string[] }) =>
        customRoleIds.includes("cli-login")
          ? [{ id: "cli-login", permissions: loginPermissions }]
          : [],
      ),
    findProjectLineage: vi.fn().mockImplementation(async (projectId: string) => ({
      teamId: projectId === PROJECT ? TEAM : OTHER_TEAM,
      organizationId: ORG,
    })),
    findTeamOrganization: vi.fn().mockResolvedValue({ organizationId: ORG }),
  });
  return AuthzService.create({
    policies: MemoryAuthzOrganizationPolicyRepository.create(),
    isOnEngine: async () => true,
    repository: reader,
    listing: new StubAuthzListingRepository(),
    bindings: new StubAuthzManagedGrantRepository(),
  });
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
        const authz = authzFor({ owner: OWNERS[role], loginPermissions: [...login] });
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
      const owner: Owner = { ...OWNERS.Member, bindings: [...OWNERS.Member.bindings] };
      const authz = authzFor({ owner, loginPermissions: CLI_DEFAULT });
      const read = (id: string, teamId: string) =>
        authz.check({ principal: KEY, permission: "traces:view", scope: project(id, teamId) });

      expect((await read(PROJECT, TEAM)).allowed).toBe(true);
      expect((await read(OTHER_PROJECT, OTHER_TEAM)).allowed).toBe(false);

      owner.bindings.push(binding("member", "TEAM", OTHER_TEAM));

      expect((await read(OTHER_PROJECT, OTHER_TEAM)).allowed).toBe(true);
    });
  });

  describe("when a login narrowed to one project asks for an organization permission", () => {
    /** @scenario "A login narrowed to projects can't act at organization level" */
    it("is refused though the owner is Admin", async () => {
      const authz = authzFor({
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
