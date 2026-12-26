/**
 * The ceiling on what a credential may be granted. This is the escalation boundary for API
 * keys: whatever a key ends up holding has to be something its creator already held, at that
 * scope.
 */

import {
  AggregateProjectHasNoCredentialError,
  ApiKeyScopeViolationError,
} from "@langwatch/api-key-contract";
import type { ApiKeyScope } from "@langwatch/api-key-contract";
import type { AuthzGrantIdInput } from "@langwatch/authz-contract";
import { MemberNotFoundError } from "@langwatch/organization-contract";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { ApiKeyGrantPolicyService } from "../api-key-grant-policy.service.ts";

type Fakes = {
  can?: boolean;
  allow?: (permission: string) => boolean;
  /** What the resolver holds at one scope, when it differs by scope. */
  allowAt?: (scopeId: string, permission: string) => boolean;
  permissionsAsked?: string[];
  userBindings?: { scopeType: string; scopeId: string; role: string; expiresAt?: Date | null }[];
  scopeBindings?: { apiKeyId: string; role: string; expiresAt?: Date | null }[];
  customRoles?: { id: string; permissions: unknown }[];
  team?: "found" | "missing";
  seat?: "ADMIN" | "MEMBER" | "EXTERNAL" | "DEVELOPER" | "absent";
  project?: {
    archivedAt?: Date | null;
    kind?: string;
    team: { id: string; organizationId: string };
  };
  personalOwner?: string | null;
  attached?: { attached: string[]; duplicates: string[] };
  calls?: Record<string, unknown>[];
};

/** A stand-in for authz's grant id: one id per grant fact. */
const grantIdOf = ({ principal, scope, resourceToken, occurredAtMs }: AuthzGrantIdInput) =>
  `grant:${principal.id}:${scope.type}:${scope.id}:${resourceToken}:${occurredAtMs}`;

function policyWith(fakes: Fakes = {}) {
  const calls: Record<string, unknown>[] = [];
  const grantIdInputs: AuthzGrantIdInput[] = [];
  const service = ApiKeyGrantPolicyService.create({
    authz: {
      hasPermission: async () => true,
      can: async (input: { permission: string; principal: unknown }) => {
        calls.push({ method: "can", permission: input.permission, principal: input.principal });
        return fakes.allow?.(input.permission) ?? fakes.can ?? true;
      },
      findPermissionsBeyondCaller: async (input: {
        permissions: string[];
        caller: unknown;
        scope: unknown;
      }) => {
        calls.push({ method: "beyondCaller", scope: input.scope });
        const scopeId = (input.scope as { id: string }).id;
        return input.permissions.filter((permission) => {
          calls.push({ method: "can", permission, principal: input.caller });
          return !(
            fakes.allowAt?.(scopeId, permission) ??
            fakes.allow?.(permission) ??
            fakes.can ??
            true
          );
        });
      },
      listUserBindings: async () => fakes.userBindings ?? [],
      listScopeBindings: async () => fakes.scopeBindings ?? [],
      listUserCreatedRoles: async () => fakes.customRoles ?? [],
    },
    organizations: {
      getTeam: async () => {
        if (fakes.team === "missing") throw new Error("no such team");
        return { id: "team-1" };
      },
      getMember: async (input: { userId: string }) => {
        if (fakes.seat === "absent") throw new MemberNotFoundError(input.userId);
        return { role: fakes.seat ?? "ADMIN" };
      },
    },
    projects: {
      getWithTeam: async () =>
        fakes.project ?? {
          archivedAt: null,
          kind: "application",
          team: { id: "team-1", organizationId: "organization-1" },
        },
      findPersonalWorkspaceOwner: async () =>
        fakes.personalOwner === undefined ? null : { ownerUserId: fakes.personalOwner },
    },
    bindingIds: { generateBindingId: () => "generated-binding" },
    grants: {
      defineRole: async (input: Record<string, unknown>) => {
        calls.push({ method: "defineRole", ...input });
      },
      attachBindings: async (input: Record<string, unknown>) => {
        calls.push({ method: "attachBindings", ...input });
        return fakes.attached ?? { attached: [], duplicates: [] };
      },
      revokeBindingsWhere: async (input: Record<string, unknown>) => {
        calls.push({ method: "revokeBindingsWhere", ...input });
      },
      resolveGrantId: async (input: AuthzGrantIdInput) => {
        grantIdInputs.push(input);
        return grantIdOf(input);
      },
    },
  } as never);

  return { calls, grantIdInputs, service };
}

const ORG = "organization-1";
const scope = (over: Partial<ApiKeyScope> = {}): ApiKeyScope => ({
  scopeType: "PROJECT",
  scopeId: "project-1",
  role: "MEMBER",
  ...over,
});

describe("ApiKeyGrantPolicyService", () => {
  describe("assertCeiling()", () => {
    describe("given a user who does not hold the permission being granted", () => {
      /** @scenario "Service rejects permissions above creator ceiling" */
      /** @scenario "A personal key cannot exceed its owner's live grants" */
      it("refuses to mint a key above its owner's ceiling", async () => {
        const { service } = policyWith({ can: false });

        await expect(
          service.assertCeiling({
            principal: { type: "user", id: "user-1" },
            organizationId: ORG,
            bindings: [scope({ role: "ADMIN" })],
            permissions: [],
          }),
        ).rejects.toBeInstanceOf(ApiKeyScopeViolationError);
      });
    });

    describe("given a user whose own role is Member", () => {
      // The role each binding stands for decides what the ceiling is asked
      // about, so the same user clears MEMBER and is stopped at ADMIN.
      const memberCeiling = { allow: (permission: string) => permission !== "project:manage" };

      /** @scenario "All" mode is bounded by user ceiling */
      it("may mint a Member key but not an Admin one", async () => {
        const member = policyWith(memberCeiling);
        await expect(
          member.service.assertCeiling({
            principal: { type: "user", id: "user-1" },
            organizationId: ORG,
            bindings: [scope({ role: "MEMBER" })],
            permissions: [],
          }),
        ).resolves.toBeUndefined();

        const admin = policyWith(memberCeiling);
        await expect(
          admin.service.assertCeiling({
            principal: { type: "user", id: "user-1" },
            organizationId: ORG,
            bindings: [scope({ role: "ADMIN" })],
            permissions: [],
          }),
        ).rejects.toBeInstanceOf(ApiKeyScopeViolationError);
      });
    });

    describe("given a user who holds it", () => {
      it("allows the grant", async () => {
        const { service } = policyWith({ can: true });

        await expect(
          service.assertCeiling({
            principal: { type: "user", id: "user-1" },
            organizationId: ORG,
            bindings: [scope({ role: "ADMIN" })],
            permissions: [],
          }),
        ).resolves.toBeUndefined();
      });

      it("checks the ceiling at the binding's own scope, not the organization", async () => {
        const { service, calls } = policyWith({});

        await service.assertCeiling({
          principal: { type: "user", id: "user-1" },
          organizationId: ORG,
          bindings: [scope()],
          permissions: [],
        });

        expect(calls.filter((call) => call.method === "beyondCaller")).toEqual([
          { method: "beyondCaller", scope: { type: "project", id: "project-1" } },
        ]);
      });
    });

    describe("given an organization key as the granting credential", () => {
      /** @scenario "A key-authenticated request grants at most what the requesting key holds" */
      it("asks the ceiling of the key, not of its owner", async () => {
        const { service, calls } = policyWith({});

        await service.assertCeiling({
          principal: { type: "apiKey", id: "key-1" },
          organizationId: ORG,
          bindings: [scope()],
          permissions: [],
        });

        expect(calls.find((call) => call.method === "can")?.principal).toEqual({
          type: "apiKey",
          id: "key-1",
        });
      });
    });

    // Every permission a role confers is the ceiling, not one that stands for it:
    // a holder of only `organization:view` must not mint an organization Member key.
    describe("given each role", () => {
      const expected: [ApiKeyScope["role"], ApiKeyScope["scopeType"], string][] = [
        ["ADMIN", "ORGANIZATION", "organization:manage"],
        ["ADMIN", "PROJECT", "project:manage"],
        ["MEMBER", "ORGANIZATION", "organization:view"],
        ["MEMBER", "PROJECT", "project:update"],
        ["VIEWER", "PROJECT", "project:view"],
      ];

      for (const [role, scopeType, permission] of expected) {
        it(`requires ${permission} to grant ${role} on a ${scopeType.toLowerCase()}`, async () => {
          const { service, calls } = policyWith({});

          await service.assertCeiling({
            principal: { type: "user", id: "user-1" },
            organizationId: ORG,
            bindings: [
              scope({ role, scopeType, scopeId: scopeType === "ORGANIZATION" ? ORG : "project-1" }),
            ],
            permissions: [],
          });

          expect(
            calls.filter((call) => call.method === "can").map((call) => call.permission),
          ).toContain(permission);
        });
      }

      /** @scenario "A built-in role is checked as every permission it confers" */
      it("refuses an organization Member key to someone who holds only organization:view", async () => {
        const { service } = policyWith({
          allow: (permission) => permission === "organization:view",
        });

        await expect(
          service.assertCeiling({
            principal: { type: "user", id: "user-1" },
            organizationId: ORG,
            bindings: [scope({ role: "MEMBER", scopeType: "ORGANIZATION", scopeId: ORG })],
            permissions: [],
          }),
        ).rejects.toBeInstanceOf(ApiKeyScopeViolationError);
      });
    });

    describe("given a CUSTOM binding naming a role", () => {
      it("checks every permission that role carries", async () => {
        const { service, calls } = policyWith({
          customRoles: [{ id: "role-1", permissions: ["project:manage", "project:view"] }],
        });

        await service.assertCeiling({
          principal: { type: "user", id: "user-1" },
          organizationId: ORG,
          bindings: [scope({ role: "CUSTOM", customRoleId: "role-1" })],
          permissions: [],
        });

        expect(
          calls.filter((call) => call.method === "can").map((call) => call.permission),
        ).toEqual(["project:manage", "project:view"]);
      });

      it("refuses a role it cannot resolve, rather than granting nothing and passing", async () => {
        const { service } = policyWith({ customRoles: [] });

        await expect(
          service.assertCeiling({
            principal: { type: "user", id: "user-1" },
            organizationId: ORG,
            bindings: [scope({ role: "CUSTOM", customRoleId: "role-1" })],
            permissions: [],
          }),
        ).rejects.toBeInstanceOf(ApiKeyScopeViolationError);
      });

      it("refuses a role whose permissions are not strings", async () => {
        const { service } = policyWith({ customRoles: [{ id: "role-1", permissions: [{}, 7] }] });

        await expect(
          service.assertCeiling({
            principal: { type: "user", id: "user-1" },
            organizationId: ORG,
            bindings: [scope({ role: "CUSTOM", customRoleId: "role-1" })],
            permissions: [],
          }),
        ).rejects.toBeInstanceOf(ApiKeyScopeViolationError);
      });
    });
  });

  describe("grantablePermissions()", () => {
    // The drawers offer what this returns, so it must be what the mint's ceiling accepts.
    const groupViewer = {
      // No direct grant at all: the resolver holds read on traces and annotations only
      // through a group bound to the project.
      userBindings: [],
      allow: (permission: string) =>
        permission === "traces:view" || permission === "annotations:view",
    };

    describe("given a user whose only access to the project comes through a group", () => {
      it("offers what the group grants there", async () => {
        const { service } = policyWith(groupViewer);

        const offered = await service.grantablePermissions({
          principal: { type: "user", id: "user-1" },
          organizationId: ORG,
          scopes: [{ scopeType: "PROJECT", scopeId: "project-1" }],
        });

        expect(offered.toSorted()).toEqual(["annotations:view", "traces:view"]);
      });

      it("offers only what the mint then accepts", async () => {
        const { service } = policyWith(groupViewer);
        const principal = { type: "user" as const, id: "user-1" };
        const offered = await service.grantablePermissions({
          principal,
          organizationId: ORG,
          scopes: [{ scopeType: "PROJECT", scopeId: "project-1" }],
        });

        await expect(
          service.assertCeiling({
            principal,
            organizationId: ORG,
            bindings: [scope({ role: "CUSTOM" })],
            permissions: offered,
          }),
        ).resolves.toBeUndefined();
      });
    });

    describe("given an organization admin binding on a project", () => {
      it("never offers a permission a project binding cannot carry", async () => {
        const { service } = policyWith({ can: true });

        const offered = await service.grantablePermissions({
          principal: { type: "user", id: "user-1" },
          organizationId: ORG,
          scopes: [{ scopeType: "PROJECT", scopeId: "project-1" }],
        });

        expect(offered).toContain("traces:view");
        expect(offered).not.toContain("organization:view");
      });
    });

    describe("given several scopes", () => {
      it("offers only what the user holds at every one of them", async () => {
        const { service } = policyWith({
          allowAt: (scopeId, permission) =>
            permission === "traces:view" ||
            (scopeId === "project-1" && permission === "annotations:view"),
        });

        const offered = await service.grantablePermissions({
          principal: { type: "user", id: "user-1" },
          organizationId: ORG,
          scopes: [
            { scopeType: "PROJECT", scopeId: "project-1" },
            { scopeType: "TEAM", scopeId: "team-1" },
          ],
        });

        expect(offered).toEqual(["traces:view"]);
      });
    });

    describe("given a team outside this organization", () => {
      it("refuses rather than answering", async () => {
        const { service } = policyWith({ team: "missing" });

        await expect(
          service.grantablePermissions({
            principal: { type: "user", id: "user-1" },
            organizationId: ORG,
            scopes: [{ scopeType: "TEAM", scopeId: "team-x" }],
          }),
        ).rejects.toBeInstanceOf(ApiKeyScopeViolationError);
      });
    });
  });

  describe("validateScope()", () => {
    describe("given an organization scope for a different organization", () => {
      it("refuses it", async () => {
        const { service } = policyWith({});

        await expect(
          service.validateScope(scope({ scopeType: "ORGANIZATION", scopeId: "other-org" }), ORG),
        ).rejects.toBeInstanceOf(ApiKeyScopeViolationError);
      });
    });

    describe("given a team that is not in this organization", () => {
      it("refuses it", async () => {
        const { service } = policyWith({ team: "missing" });

        await expect(
          service.validateScope(scope({ scopeType: "TEAM", scopeId: "team-9" }), ORG),
        ).rejects.toBeInstanceOf(ApiKeyScopeViolationError);
      });
    });

    describe("given a project owned by another organization", () => {
      /** @scenario "Service validates scope belongs to organization" */
      it("refuses it, rather than resolving a scope across the tenant boundary", async () => {
        const { service } = policyWith({
          project: { archivedAt: null, team: { id: "team-1", organizationId: "other-org" } },
        });

        await expect(service.validateScope(scope(), ORG)).rejects.toBeInstanceOf(
          ApiKeyScopeViolationError,
        );
      });
    });

    describe("given an archived project", () => {
      it("refuses it", async () => {
        const { service } = policyWith({
          project: { archivedAt: new Date(), team: { id: "team-1", organizationId: ORG } },
        });

        await expect(service.validateScope(scope(), ORG)).rejects.toBeInstanceOf(
          ApiKeyScopeViolationError,
        );
      });
    });

    describe("given an aggregate project in this organization", () => {
      /** @scenario "Aggregate onboarding mints no credential" */
      it("refuses it, because an aggregate owns no credential", async () => {
        const { service } = policyWith({
          project: {
            archivedAt: null,
            kind: "aggregate",
            team: { id: "team-1", organizationId: ORG },
          },
        });

        await expect(service.validateScope(scope(), ORG)).rejects.toBeInstanceOf(
          AggregateProjectHasNoCredentialError,
        );
      });
    });

    describe("given a live project in this organization", () => {
      it("resolves it with the team that carries it", async () => {
        const { service } = policyWith({});

        await expect(service.validateScope(scope(), ORG)).resolves.toEqual({
          type: "project",
          id: "project-1",
          teamId: "team-1",
          organizationId: ORG,
        });
      });
    });
  });

  describe("assertPersonalScopesOwnedBy()", () => {
    describe("given a personal workspace belonging to somebody else", () => {
      it("refuses to grant it away", async () => {
        const { service } = policyWith({ personalOwner: "user-2" });

        await expect(
          service.assertPersonalScopesOwnedBy({
            scopes: [scope()],
            organizationId: ORG,
            ownerUserId: "user-1",
            isSystemManaged: false,
          }),
        ).rejects.toBeInstanceOf(ApiKeyScopeViolationError);
      });
    });

    describe("given a system-managed key with no owner", () => {
      /** @scenario "Only a platform-minted key with no owner may be bound to a personal workspace it is not owned in" */
      it("allows a personal workspace without making the key the owner's", async () => {
        const { service } = policyWith({ personalOwner: "user-2" });

        await expect(
          service.assertPersonalScopesOwnedBy({
            scopes: [scope()],
            organizationId: ORG,
            ownerUserId: null,
            isSystemManaged: true,
          }),
        ).resolves.toBeUndefined();
      });
    });

    describe("given an ownerless key a person asked for", () => {
      it("refuses a personal workspace", async () => {
        const { service } = policyWith({ personalOwner: "user-2" });

        await expect(
          service.assertPersonalScopesOwnedBy({
            scopes: [scope()],
            organizationId: ORG,
            ownerUserId: null,
            isSystemManaged: false,
          }),
        ).rejects.toBeInstanceOf(ApiKeyScopeViolationError);
      });
    });

    describe("given the owner's own personal workspace", () => {
      it("allows it", async () => {
        const { service } = policyWith({ personalOwner: "user-1" });

        await expect(
          service.assertPersonalScopesOwnedBy({
            scopes: [scope()],
            organizationId: ORG,
            ownerUserId: "user-1",
            isSystemManaged: false,
          }),
        ).resolves.toBeUndefined();
      });
    });
  });

  describe("findValidatedPermissions()", () => {
    describe("given permissions outside restricted mode", () => {
      it("refuses them", () => {
        const { service } = policyWith({});

        expect(() =>
          service.findValidatedPermissions({
            bindings: [scope()],
            permissionMode: "all",
            permissions: ["project:view"],
          }),
        ).toThrow(ApiKeyScopeViolationError);
      });
    });

    describe("given restricted mode with no CUSTOM binding", () => {
      it("refuses it", () => {
        const { service } = policyWith({});

        expect(() =>
          service.findValidatedPermissions({
            bindings: [scope()],
            permissionMode: "restricted",
            permissions: ["project:view"],
          }),
        ).toThrow(ApiKeyScopeViolationError);
      });
    });

    describe("given a CUSTOM binding with no permissions", () => {
      it("refuses it, rather than minting a role that grants nothing", () => {
        const { service } = policyWith({});

        expect(() =>
          service.findValidatedPermissions({
            bindings: [scope({ role: "CUSTOM" })],
            permissionMode: "restricted",
            permissions: [],
          }),
        ).toThrow(ApiKeyScopeViolationError);
      });
    });

    describe("given a permission on personal projects", () => {
      /** @scenario PP28g A key is never saved with the right */
      it.each(["personalProjects:view", "personalProjects:manage"])("refuses %s", (permission) => {
        const { service } = policyWith({});
        const savedWith = (permissions: string[]) =>
          service.findValidatedPermissions({
            bindings: [scope({ role: "CUSTOM" })],
            permissionMode: "restricted",
            permissions,
          });

        expect(() => savedWith(["traces:view", permission])).toThrow(
          `${permission} cannot be put on an API key`,
        );
        expect(savedWith(["traces:view"])).toEqual(["traces:view"]);
      });
    });

    describe("given a permission that is not resource:action", () => {
      it("refuses it", () => {
        const { service } = policyWith({});

        expect(() =>
          service.findValidatedPermissions({
            bindings: [scope({ role: "CUSTOM" })],
            permissionMode: "restricted",
            permissions: ["wildcard-everything"],
          }),
        ).toThrow(ApiKeyScopeViolationError);
      });
    });

    describe("given a valid restricted selection", () => {
      it("returns the permissions sorted, so the same grant has one spelling", () => {
        const { service } = policyWith({});

        expect(
          service.findValidatedPermissions({
            bindings: [scope({ role: "CUSTOM" })],
            permissionMode: "restricted",
            permissions: ["project:view", "organization:view"],
          }),
        ).toEqual(["organization:view", "project:view"]);
      });
    });

    describe("given no permissions and no CUSTOM binding", () => {
      it("asks for nothing", () => {
        const { service } = policyWith({});

        expect(
          service.findValidatedPermissions({ bindings: [scope()], permissionMode: "all" }),
        ).toBeUndefined();
      });
    });
  });

  describe("isOrgAdmin()", () => {
    describe("given an admin binding on a different organization", () => {
      it("does not count it", async () => {
        const { service } = policyWith({
          userBindings: [{ scopeType: "ORGANIZATION", scopeId: "other-org", role: "ADMIN" }],
        });

        await expect(service.isOrgAdmin({ userId: "user-1", organizationId: ORG })).resolves.toBe(
          false,
        );
      });
    });

    describe("given an admin binding on a team rather than the organization", () => {
      it("does not count it", async () => {
        const { service } = policyWith({
          userBindings: [{ scopeType: "TEAM", scopeId: ORG, role: "ADMIN" }],
        });

        await expect(service.isOrgAdmin({ userId: "user-1", organizationId: ORG })).resolves.toBe(
          false,
        );
      });
    });

    describe("given an organization admin grant past its end moment", () => {
      /** @scenario "An expired organization admin is not an admin for API key management" */
      it("does not count it", async () => {
        const { service } = policyWith({
          userBindings: [
            {
              scopeType: "ORGANIZATION",
              scopeId: ORG,
              role: "ADMIN",
              expiresAt: new Date("2020-01-01T00:00:00.000Z"),
            },
          ],
        });

        await expect(service.isOrgAdmin({ userId: "user-1", organizationId: ORG })).resolves.toBe(
          false,
        );
      });
    });

    describe("given an organization admin binding left on a Developer seat", () => {
      it("does not count it", async () => {
        const { service } = policyWith({
          seat: "DEVELOPER",
          userBindings: [{ scopeType: "ORGANIZATION", scopeId: ORG, role: "ADMIN" }],
        });

        await expect(service.isOrgAdmin({ userId: "user-1", organizationId: ORG })).resolves.toBe(
          false,
        );
      });
    });

    describe("given an organization admin binding left on a Lite Member seat", () => {
      it("does not count it", async () => {
        const { service } = policyWith({
          seat: "EXTERNAL",
          userBindings: [{ scopeType: "ORGANIZATION", scopeId: ORG, role: "ADMIN" }],
        });

        await expect(service.isOrgAdmin({ userId: "user-1", organizationId: ORG })).resolves.toBe(
          false,
        );
      });
    });

    describe("given an organization admin binding for someone no longer a member", () => {
      it("does not count it", async () => {
        const { service } = policyWith({
          seat: "absent",
          userBindings: [{ scopeType: "ORGANIZATION", scopeId: ORG, role: "ADMIN" }],
        });

        await expect(service.isOrgAdmin({ userId: "user-1", organizationId: ORG })).resolves.toBe(
          false,
        );
      });
    });

    describe("given an organization admin binding", () => {
      it("counts it", async () => {
        const { service } = policyWith({
          userBindings: [{ scopeType: "ORGANIZATION", scopeId: ORG, role: "ADMIN" }],
        });

        await expect(service.isOrgAdmin({ userId: "user-1", organizationId: ORG })).resolves.toBe(
          true,
        );
      });
    });
  });

  describe("isOrgAdminApiKey()", () => {
    describe("given the key's organization admin grant past its end moment", () => {
      /** @scenario "An expired organization admin is not an admin for API key management" */
      it("does not count it", async () => {
        const { service } = policyWith({
          scopeBindings: [
            { apiKeyId: "key-1", role: "ADMIN", expiresAt: new Date("2020-01-01T00:00:00.000Z") },
          ],
        });

        await expect(
          service.isOrgAdminApiKey({ apiKeyId: "key-1", organizationId: ORG }),
        ).resolves.toBe(false);
      });
    });
  });

  describe("writeBindings()", () => {
    const input = {
      apiKeyId: "key-1",
      organizationId: ORG,
      bindings: [scope()],
      actor: { type: "user" as const, id: "user-1" },
      caller: { type: "user" as const, id: "user-1" },
      replace: true,
    };

    describe("given a key created by a person", () => {
      /** @scenario "A service key's grants are bounded by the person who creates it" */
      it("asks authz's ceiling as that person for built-in roles, and as the system for the key's own role", async () => {
        const { service, calls } = policyWith({});

        await service.writeBindings({
          ...input,
          bindings: [
            scope({ role: "ADMIN", scopeType: "ORGANIZATION", scopeId: ORG }),
            scope({ role: "CUSTOM" }),
          ],
          permissions: ["traces:view"],
        });

        expect(
          calls
            .filter((call) => call.method === "attachBindings")
            .map((call) => ({ caller: call.caller, bindings: call.bindings })),
        ).toEqual([
          {
            caller: { type: "user", id: "user-1" },
            bindings: [expect.objectContaining({ role: "ADMIN", scopeType: "ORGANIZATION" })],
          },
          {
            caller: { type: "system" },
            bindings: [expect.objectContaining({ role: "CUSTOM", customRoleId: "apikey:key-1" })],
          },
        ]);
      });
    });

    describe("given a replace where every requested binding already exists", () => {
      // The ordinary edit: the form resubmits the key's current scopes while
      // changing its name. Everything comes back as a duplicate and nothing is
      // freshly attached — and the bindings to keep are exactly those
      // duplicates, so they have to survive the revoke.
      /** @scenario "Editing a key without changing its scopes keeps them" */
      it("keeps the bindings it just confirmed, rather than revoking them all", async () => {
        const { service, calls } = policyWith({
          attached: { attached: [], duplicates: ["binding-1"] },
        });

        await service.writeBindings(input);

        expect(calls.find((call) => call.method === "revokeBindingsWhere")?.where).toEqual({
          apiKeyId: "key-1",
          id: { notIn: ["binding-1"] },
        });
      });
    });

    describe("given a replace that attaches some and repeats others", () => {
      /** @scenario "Replacing grants is fail-safe" */
      it("revokes the previous grants only after the new ones are attached", async () => {
        const { service, calls } = policyWith({
          attached: { attached: ["binding-2"], duplicates: ["binding-1"] },
        });

        await service.writeBindings(input);

        const order = calls.map((call) => call.method);
        expect(order.indexOf("revokeBindingsWhere")).toBeGreaterThan(
          order.lastIndexOf("attachBindings"),
        );
      });

      it("keeps both", async () => {
        const { service, calls } = policyWith({
          attached: { attached: ["binding-2"], duplicates: ["binding-1"] },
        });

        await service.writeBindings(input);

        expect(calls.find((call) => call.method === "revokeBindingsWhere")?.where).toEqual({
          apiKeyId: "key-1",
          id: { notIn: ["binding-2", "binding-1"] },
        });
      });
    });

    describe("given a replace with nothing to keep", () => {
      it("revokes every binding on the key", async () => {
        const { service, calls } = policyWith({ attached: { attached: [], duplicates: [] } });

        await service.writeBindings({ ...input, bindings: [] });

        expect(calls.find((call) => call.method === "revokeBindingsWhere")?.where).toEqual({
          apiKeyId: "key-1",
        });
      });
    });

    describe("given no replace", () => {
      it("revokes nothing", async () => {
        const { service, calls } = policyWith({});

        await service.writeBindings({ ...input, replace: false });

        expect(calls.some((call) => call.method === "revokeBindingsWhere")).toBe(false);
      });
    });

    describe("given permissions for a restricted-mode key", () => {
      /**
       * A restricted key's role is defined in the ledger before the binding
       * naming it is attached — otherwise a request made the instant the key
       * is returned could resolve the binding's custom role before it exists.
       */
      /** @scenario "A new restricted key is usable the moment it is returned" */
      it("finishes the role definition before attaching the binding", async () => {
        const { service, calls } = policyWith({});

        await service.writeBindings({
          ...input,
          bindings: [scope({ role: "CUSTOM" })],
          permissions: ["traces:view"],
        });

        const methodOrder = calls.map((call) => call.method);
        expect(methodOrder.indexOf("defineRole")).toBeLessThan(
          methodOrder.indexOf("attachBindings"),
        );
      });
    });

    describe("given a key's role and grants written on its create, then on an edit", () => {
      const created = {
        ...input,
        replace: false,
        bindings: [scope({ role: "CUSTOM" })],
        permissions: ["traces:view", "project:view"],
        createdAt: Temporal.Instant.from("2026-10-01T10:00:00Z"),
      };
      const sent = (calls: Record<string, unknown>[]) =>
        calls.flatMap((call) =>
          call.method === "defineRole" || call.method === "attachBindings"
            ? [
                {
                  commandId: call.commandId,
                  occurredAtMs: call.occurredAtMs,
                  bindings: call.bindings,
                },
              ]
            : [],
        );

      /** @scenario "A held key's retries send its own role and grant under the same ids" */
      it("sends one id per content on create and none on an edit", async () => {
        const first = policyWith({});
        const retry = policyWith({});
        const changed = policyWith({});
        const edit = policyWith({});

        await first.service.writeBindings(created);
        await retry.service.writeBindings({
          ...created,
          permissions: created.permissions.toReversed(),
        });
        await changed.service.writeBindings({ ...created, permissions: ["traces:view"] });
        const { createdAt: _createdAt, ...edited } = created;
        await edit.service.writeBindings(edited);

        const [define, attach] = sent(first.calls);
        expect(define?.commandId).toMatch(/^apikeygrant:key-1:[0-9a-f]{32}$/);
        expect(attach?.commandId).toBe(define?.commandId);
        // Both carry the key's creation, so a late retry never overwrites a later edit.
        expect([define?.occurredAtMs, attach?.occurredAtMs]).toEqual([
          created.createdAt.epochMilliseconds,
          created.createdAt.epochMilliseconds,
        ]);
        // The grant's id is authz's, asked for the key, scope, role and creation.
        expect(first.grantIdInputs).toEqual([
          {
            organizationId: ORG,
            principal: { type: "apiKey", id: "key-1" },
            scope: { type: "PROJECT", id: "project-1" },
            resourceToken: JSON.stringify(["CUSTOM", "apikey:key-1"]),
            occurredAtMs: created.createdAt.epochMilliseconds,
          },
        ]);
        expect(attach?.bindings).toEqual([
          expect.objectContaining({ bindingId: grantIdOf(first.grantIdInputs[0]!) }),
        ]);
        expect(sent(retry.calls)).toEqual(sent(first.calls));
        expect(sent(changed.calls)[0]?.commandId).not.toBe(define?.commandId);
        expect(sent(edit.calls).map((call) => [call.commandId, call.occurredAtMs])).toEqual([
          [undefined, undefined],
          [undefined, undefined],
        ]);
        expect(sent(edit.calls)[1]?.bindings).toEqual([
          expect.objectContaining({ bindingId: "generated-binding" }),
        ]);
        expect(edit.grantIdInputs).toEqual([]);
      });

      /** @scenario "A held key's retries send its own role and grant under the same ids" */
      it("names an extra binding the same on a retry, and fresh on an edit", async () => {
        const withExtra = {
          ...created,
          bindings: [...created.bindings, scope({ role: "VIEWER", scopeId: "project-2" })],
        };
        const first = policyWith({});
        const retry = policyWith({});
        const edit = policyWith({});

        await first.service.writeBindings(withExtra);
        await retry.service.writeBindings(withExtra);
        const { createdAt: _createdAt, ...edited } = withExtra;
        await edit.service.writeBindings(edited);

        // The define, then the extra binding's attach, then the own role's.
        const [define, extra, own] = sent(first.calls);
        expect(extra?.commandId).toBe(define?.commandId);
        expect(own?.commandId).toBe(define?.commandId);
        const [extraId] = (extra?.bindings ?? []) as { bindingId: string }[];
        const [ownId] = (own?.bindings ?? []) as { bindingId: string }[];
        expect([extraId?.bindingId, ownId?.bindingId]).toEqual(first.grantIdInputs.map(grantIdOf));
        expect(extraId?.bindingId).not.toBe(ownId?.bindingId);
        expect(sent(retry.calls)).toEqual(sent(first.calls));
        expect(sent(edit.calls).map((call) => call.commandId)).toEqual([
          undefined,
          undefined,
          undefined,
        ]);
        expect(sent(edit.calls)[1]?.bindings).toEqual([
          expect.objectContaining({ role: "VIEWER", bindingId: "generated-binding" }),
        ]);
      });
    });

    describe("given permissions", () => {
      const restricted = {
        ...input,
        bindings: [scope({ role: "CUSTOM" })],
        permissions: ["project:view", "organization:view"],
      };

      /** @scenario "Service stores CustomRole permissions as sorted array" */
      it("stores them sorted, so the same grant has one spelling on the role", async () => {
        const { service, calls } = policyWith({});

        await service.writeBindings(restricted);

        expect(calls.find((call) => call.method === "defineRole")).toMatchObject({
          permissions: ["organization:view", "project:view"],
        });
      });

      /** @scenario "Creating a restricted key creates a CustomRole and links it to bindings" */
      it("mints the key's own role and points its CUSTOM bindings at it", async () => {
        const { service, calls } = policyWith({});

        const result = await service.writeBindings(restricted);

        expect(calls.find((call) => call.method === "defineRole")).toMatchObject({
          roleId: "apikey:key-1",
          kind: "system_api_key",
        });
        expect(result[0]?.customRoleId).toBe("apikey:key-1");
      });

      /** @scenario "Updating a key from All to Restricted upserts a CustomRole" */
      it("reuses the same role id when an existing key becomes restricted", async () => {
        // The update path names no role id, so a key that gains permissions
        // later lands on the one derived from its own id rather than a second
        // role alongside the first.
        const { service, calls } = policyWith({});

        await service.writeBindings({ ...restricted, replace: true, roleId: undefined });

        expect(calls.filter((call) => call.method === "defineRole")).toMatchObject([
          { roleId: "apikey:key-1" },
        ]);
      });

      it("leaves non-CUSTOM bindings unlinked", async () => {
        const { service } = policyWith({});

        const result = await service.writeBindings({
          ...restricted,
          bindings: [scope({ role: "MEMBER" })],
        });

        expect(result[0]?.customRoleId).toBeUndefined();
      });
    });
  });
});
