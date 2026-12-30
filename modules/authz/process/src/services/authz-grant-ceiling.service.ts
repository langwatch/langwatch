import { PERSONAL_PROJECTS_VIEW_PERMISSION } from "@langwatch/authorization";
import {
  assertBindingScopeCanGrantPermissions,
  AuthzBillingOnlyNoAccessError,
  CustomRoleIdRequiredError,
  CustomRoleNotAssignableError,
  GrantExceedsCallerPermissionsError,
  permissionsConferred,
  PersonalProjectRightPeopleOnlyError,
  RoleBindingNotFoundError,
  type AuthzBindingWrite,
  type AuthzGrantCaller,
  type AuthzPrincipalRef,
  type GivenInPerson,
} from "@langwatch/authz-contract";

import type {
  AuthzManagedBindingRow,
  AuthzManagedGrantRepository,
} from "../repositories/authz-managed-grant.repository.ts";
import type { AuthzGrantWriterPermissions } from "./authz-grant-writer.service.ts";
import {
  type ArePersonalProjectsOpen,
  AuthzViewerRightService,
} from "./authz-viewer-right.service.ts";

const WIRE_SCOPE = { ORGANIZATION: "organization", TEAM: "team", PROJECT: "project" } as const;

/** A binding whose holder may differ from the next one's: each says whether it goes to a person. */
type AddressedBinding = AuthzBindingWrite & Readonly<{ isForPerson: boolean }>;

/** Whether a custom role's stored permissions are a list at all. */
function isPermissionList(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

/** The permission names in a custom role's stored list. */
function permissionNames(list: unknown[]): string[] {
  return list.filter((permission): permission is string => typeof permission === "string");
}

function assertScopeCanGrantRole({
  binding,
  rolesById,
}: {
  binding: AuthzBindingWrite;
  rolesById: ReadonlyMap<string, readonly string[]>;
}): void {
  if (binding.scopeType === "ORGANIZATION" || !binding.customRoleId) {
    return;
  }

  assertBindingScopeCanGrantPermissions({
    scopeType: binding.scopeType,
    permissions: rolesById.get(binding.customRoleId) ?? [],
  });
}

/** The escalation ceiling: a binding never confers what the caller lacks at its scope. */
export class AuthzGrantCeilingService {
  static create(options: {
    bindings: Pick<
      AuthzManagedGrantRepository,
      "findAssignableRoles" | "findBinding" | "isBillingOnlyMember"
    >;
    permissions: Pick<AuthzGrantWriterPermissions, "findPermissionsBeyondCaller">;
    /** Left out, no organization is open, so nobody can give the right to look inside. */
    arePersonalProjectsOpen?: ArePersonalProjectsOpen | undefined;
  }): AuthzGrantCeilingService {
    const viewerRight = AuthzViewerRightService.create({
      permissions: options.permissions,
      arePersonalProjectsOpen: options.arePersonalProjectsOpen ?? (async () => false),
    });
    return new AuthzGrantCeilingService(options.bindings, viewerRight);
  }

  private constructor(
    private readonly bindings: Pick<
      AuthzManagedGrantRepository,
      "findAssignableRoles" | "findBinding" | "isBillingOnlyMember"
    >,
    private readonly viewerRight: AuthzViewerRightService,
  ) {}

  async validateRoles({
    organizationId,
    bindings,
  }: {
    organizationId: string;
    bindings: readonly AuthzBindingWrite[];
  }): Promise<ReadonlyMap<string, readonly string[]>> {
    const customBindings = bindings.filter((binding) => {
      if (binding.role !== "CUSTOM") {
        return false;
      }

      if (!binding.customRoleId) {
        throw new CustomRoleIdRequiredError();
      }

      return true;
    });
    const roleIds = [
      ...new Set(
        customBindings.flatMap((binding) => (binding.customRoleId ? [binding.customRoleId] : [])),
      ),
    ];
    if (roleIds.length === 0) {
      return new Map();
    }

    const roles = await this.bindings.findAssignableRoles({
      organizationId,
      roleIds,
    });
    const rolesById = new Map<string, readonly string[]>();
    for (const role of roles) {
      if (!isPermissionList(role.permissions)) throw new CustomRoleNotAssignableError(role.id);
      rolesById.set(role.id, permissionNames(role.permissions));
    }
    const missingRoleId = roleIds.find((roleId) => !rolesById.has(roleId));
    if (missingRoleId) {
      throw new CustomRoleNotAssignableError(missingRoleId);
    }

    for (const binding of customBindings) {
      assertScopeCanGrantRole({ binding, rolesById });
    }

    return rolesById;
  }

  /** Billing only holds no binding at any scope (ADR-205): refused before anything is written. */
  async assertNoBillingOnlyPrincipal({
    organizationId,
    userIds,
  }: {
    organizationId: string;
    userIds: readonly (string | null | undefined)[];
  }): Promise<void> {
    for (const userId of new Set(userIds)) {
      if (userId && (await this.bindings.isBillingOnlyMember({ organizationId, userId }))) {
        throw new AuthzBillingOnlyNoAccessError();
      }
    }
  }

  /**
   * The ceiling for a ledger write that arrives already composed (`attachBindings`): a person or
   * key never grants beyond what it holds; a `system` write follows from an act already checked.
   */
  async assertBindingsWithinCaller({
    organizationId,
    caller,
    bindings,
  }: {
    organizationId: string;
    caller: AuthzGrantCaller;
    bindings: readonly AddressedBinding[];
  }): Promise<void> {
    if (caller.type === "system" || bindings.length === 0) return;
    const rolesById = await this.validateRoles({ organizationId, bindings });
    for (const binding of bindings) {
      const { isForPerson } = binding;
      await this.assertWithinCaller({
        organizationId,
        caller,
        bindings: [binding],
        rolesById,
        isForPerson,
      });
    }
  }

  /**
   * The same ceiling for a role change: the new role and the current one, at the
   * binding's scope.
   */
  async assertRoleChangeWithinCaller({
    organizationId,
    caller,
    bindingId,
    role,
    customRoleId,
  }: {
    organizationId: string;
    caller: AuthzGrantCaller;
    bindingId: string;
    role: AuthzBindingWrite["role"];
    customRoleId: string | null;
  }): Promise<void> {
    if (caller.type === "system") return;
    const binding = await this.bindings.findBinding({ organizationId, bindingId });
    if (!binding) throw new RoleBindingNotFoundError(bindingId);
    await this.assertBindingsWithinCaller({
      organizationId,
      caller,
      bindings: [
        {
          role,
          customRoleId,
          scopeType: binding.scopeType,
          scopeId: binding.scopeId,
          isForPerson: binding.userId !== null,
        },
      ],
    });
    await this.assertHeldWithinCaller({ organizationId, caller, binding });
  }

  /**
   * A caller changes or takes away only a binding that confers nothing beyond their own standing,
   * but for the right to look inside personal projects: no admin holds it, any may take it away.
   */
  async assertHeldWithinCaller({
    organizationId,
    caller,
    binding,
  }: {
    organizationId: string;
    caller: AuthzPrincipalRef;
    binding: AuthzManagedBindingRow;
  }): Promise<void> {
    const roles = binding.customRoleId
      ? await this.bindings.findAssignableRoles({
          organizationId,
          roleIds: [binding.customRoleId],
        })
      : [];
    const rolesById = new Map(
      roles.map((role) => [
        role.id,
        (isPermissionList(role.permissions) ? permissionNames(role.permissions) : []).filter(
          (permission) => permission !== PERSONAL_PROJECTS_VIEW_PERMISSION,
        ),
      ]),
    );
    await this.assertWithinCaller({ organizationId, caller, bindings: [binding], rolesById });
  }

  /**
   * Every door's one escalation check: a binding never confers what the caller lacks there. A door
   * a person can give the right to look inside at also says who gives it, and whether to a person.
   */
  async assertWithinCaller({
    organizationId,
    caller,
    bindings,
    rolesById,
    givenInPersonBy,
    isForPerson = false,
  }: {
    organizationId: string;
    caller: AuthzPrincipalRef;
    bindings: readonly AuthzBindingWrite[];
    rolesById: ReadonlyMap<string, readonly string[]>;
    isForPerson?: boolean;
  } & GivenInPerson): Promise<void> {
    for (const binding of bindings) {
      const conferred = [
        ...permissionsConferred({
          role: binding.role,
          scopeType: binding.scopeType,
          customPermissions: rolesById.get(binding.customRoleId ?? "") ?? [],
        }),
      ];
      // First, since who gives it, and whether the organization is open, change nothing here.
      if (!isForPerson && conferred.includes(PERSONAL_PROJECTS_VIEW_PERMISSION)) {
        throw new PersonalProjectRightPeopleOnlyError();
      }
      // Nobody answers for an anonymous write, so it grants nothing (a public demo view included).
      const missing =
        caller.type === "anonymous"
          ? conferred
          : await this.viewerRight.findPermissionsBeyondGiver({
              organizationId,
              caller,
              givenInPersonBy,
              scope: { type: WIRE_SCOPE[binding.scopeType], id: binding.scopeId },
              permissions: conferred,
            });
      if (missing.length > 0) throw new GrantExceedsCallerPermissionsError(missing);
    }
  }
}
