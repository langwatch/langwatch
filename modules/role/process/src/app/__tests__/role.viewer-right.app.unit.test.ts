/**
 * Writing a role with the right to look inside personal projects. Who may give it is authz's
 * answer (authz-viewer-right.app.integration.test.ts); this proves the role doors ask it, state
 * who gives it, never move it on a role that exists, and always delete one nobody holds.
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 * @vitest-environment node
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import {
  type AuthzDefineRoleInput,
  type AuthzFindPermissionsBeyondGiverInput,
  PersonalProjectRightInPersonOnlyError,
} from "@langwatch/authz-contract";
import {
  ROLE_KIND,
  type Role,
  type RoleCaller,
  type RoleUserCaller,
} from "@langwatch/role-contract";
import { describe, expect, it } from "vitest";

import { MemoryRoleRepository } from "../../repositories/memory/memory.role.repository.ts";
import { MemoryRoleStore } from "../../repositories/memory/memory.role.store.ts";
import { roleTrpcTransport } from "../../transport/role.trpc.ts";
import { createRoleTestApp, testBinding } from "./role.fixture.ts";

const ORG = "org-1";
const RIGHT = "personalProjects:view";
const ADAM: RoleUserCaller & Pick<RoleCaller, "givenInPersonBy"> = {
  id: "adam",
  givenInPersonBy: "adam",
};
const KEY: RoleCaller = { id: "adam", apiKeyId: "key-1" };

/** The three answers authz gives about the right; everything else is Adam's to give. */
function authzAnswer(isOpen: boolean) {
  return async ({ caller, givenInPersonBy, permissions }: AuthzFindPermissionsBeyondGiverInput) => {
    if (!permissions.includes(RIGHT)) return [];
    if (!isOpen) return [RIGHT];
    if (caller.type !== "user" || caller.id !== givenInPersonBy) {
      throw new PersonalProjectRightInPersonOnlyError();
    }
    return [];
  };
}

function world({
  isOpen = true,
  stored = ["traces:view"],
  isHeld = false,
}: { isOpen?: boolean; stored?: string[]; isHeld?: boolean } = {}) {
  const store = MemoryRoleStore.create();
  const role: Role = {
    id: "role-1",
    organizationId: ORG,
    name: "Reviewer",
    description: null,
    permissions: stored,
    kind: ROLE_KIND.CUSTOM,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
  store.save(role);
  const written: AuthzDefineRoleInput[] = [];
  const { app } = createRoleTestApp({
    roles: MemoryRoleRepository.create({ store }),
    permissions: {
      findPermissionsBeyondGiver: authzAnswer(isOpen),
      hasPermission: async () => true,
      listOrganizationBindings: async () =>
        isHeld ? [testBinding({ customRoleId: "role-1", scopeType: "ORGANIZATION" })] : [],
      defineRole: async (input) => {
        written.push(input);
      },
      deleteRole: async ({ roleId }) => store.forget({ roleId }),
    },
  });

  const create = (by: RoleCaller) =>
    app.createRole({ role: { organizationId: ORG, name: "Overseer", permissions: [RIGHT] } }, by);
  const edit = (changes: { name?: string; permissions?: string[] }, by: RoleCaller = ADAM) =>
    app.updateRoleInOrganization({ roleId: "role-1", organizationId: ORG, changes }, by);

  /** One of the signed-in doors, called with the actor the session makes. */
  const door = async (
    name: "create" | "update",
    actor: { id: string; impersonatorId?: string },
  ) => {
    const procedures = new Map<string, TrpcProcedureRequest<object>>();
    const runtime: TrpcProcedureFactory<object> = {
      procedure: (request) => {
        procedures.set(request.procedure, request);
        return {};
      },
      router: (record) => record,
    };
    roleTrpcTransport.router(runtime, () => app);
    const procedure = procedures.get(`role.${name}`);
    if (!procedure) throw new Error(`role.${name} was not declared`);
    const input = { organizationId: ORG, roleId: "role-1", name: "Overseer", permissions: [RIGHT] };
    // `handle` is typed `never` on the inert request; Reflect.apply calls it as the runtime does.
    await Reflect.apply(procedure.handle, undefined, [
      { app, input, actor: { type: "user", ...actor } },
    ]);
  };

  const deletions = {
    "Adam, signed in": () => app.deleteRole({ roleId: "role-1" }, ADAM),
    "an organisation key": () =>
      app.deleteRoleInOrganization({ roleId: "role-1", organizationId: ORG }, KEY),
  };
  const isStored = async () =>
    (
      await app.filterAssignableRoles({
        roleIds: ["role-1"],
        organizationId: ORG,
      })
    ).length > 0;

  return { create, edit, door, deletions, isStored, written };
}

describe("given an admin who does not hold the right to look inside personal projects", () => {
  describe("when overseer access is on", () => {
    /** @scenario PP28b An admin writes a role with the right only in an opened organisation */
    it("lets role.create write it in person", async () => {
      const { door, written } = world();

      await door("create", { id: "adam" });

      expect(written).toEqual([expect.objectContaining({ permissions: [RIGHT] })]);
    });

    /** @scenario PP28b An admin writes a role with the right only in an opened organisation */
    it("refuses role.create to staff signed in as him", async () => {
      const { door, written } = world();

      await expect(door("create", { id: "adam", impersonatorId: "staff" })).rejects.toMatchObject({
        code: "personal_project_right_in_person_only",
      });
      expect(written).toEqual([]);
    });

    /** @scenario PP28b An admin writes a role with the right only in an opened organisation */
    it("refuses a key", async () => {
      const { create, written } = world();

      await expect(create(KEY)).rejects.toMatchObject({
        code: "personal_project_right_in_person_only",
      });
      expect(written).toEqual([]);
    });
  });

  describe("when overseer access is off", () => {
    /** @scenario PP28b An admin writes a role with the right only in an opened organisation */
    it("refuses him as for any permission he lacks", async () => {
      const { create, written } = world({ isOpen: false });

      await expect(create(ADAM)).rejects.toMatchObject({
        code: "role_exceeds_caller_permissions",
        meta: { missingPermissions: [RIGHT] },
      });
      expect(written).toEqual([]);
    });
  });
});

describe.each([
  { who: "somebody holds", isHeld: true },
  { who: "nobody holds", isHeld: false },
])("given a role $who", ({ isHeld }) => {
  describe("when an edit would add or remove the right", () => {
    /** @scenario PP28f Editing a role never adds or removes the right */
    it.each([
      { change: "adds", stored: ["traces:view"], permissions: ["traces:view", RIGHT] },
      { change: "removes", stored: ["traces:view", RIGHT], permissions: ["traces:view"] },
    ])("refuses one that $change it, and writes nothing", async ({ stored, permissions }) => {
      const { edit, written } = world({ stored, isHeld });
      const refusal = {
        code: "grant_validation_failed",
        message:
          "The right to look inside personal projects is set when a role is created. To change it, create a new role. To take the right from somebody, remove this role from them.",
      };

      await expect(edit({ permissions })).rejects.toMatchObject(refusal);
      await expect(edit({ permissions }, KEY)).rejects.toMatchObject(refusal);
      expect(written).toEqual([]);
    });

    /** @scenario PP28f Editing a role never adds or removes the right */
    it("refuses it at the signed-in door", async () => {
      const { door, written } = world({ isHeld });

      await expect(door("update", { id: "adam" })).rejects.toMatchObject({
        code: "grant_validation_failed",
      });
      expect(written).toEqual([]);
    });
  });

  describe("when an edit leaves the right where it is", () => {
    /** @scenario PP28f Editing a role never adds or removes the right */
    it.each([
      { what: "with", stored: ["traces:view", RIGHT], permissions: ["datasets:view", RIGHT] },
      { what: "without", stored: ["traces:view"], permissions: ["datasets:view"] },
    ])(
      "renames a role $what it and changes the rest, by a key and once closed",
      async ({ stored, permissions }) => {
        const { edit, written } = world({ stored, isHeld, isOpen: false });

        await edit({ name: "Renamed", permissions }, KEY);

        expect(written).toEqual([expect.objectContaining({ name: "Renamed", permissions })]);
      },
    );
  });
});

describe.each([
  { access: "on", isOpen: true },
  { access: "off", isOpen: false },
])("given a role with the right that nobody holds, and overseer access $access", ({ isOpen }) => {
  describe("when it is deleted", () => {
    /** @scenario PP29 The right can always be taken away */
    it.each(["Adam, signed in", "an organisation key"] as const)("lets %s do it", async (who) => {
      const { deletions, isStored } = world({ stored: ["traces:view", RIGHT], isOpen });
      expect(await isStored()).toBe(true);

      await deletions[who]();

      expect(await isStored()).toBe(false);
    });
  });
});
