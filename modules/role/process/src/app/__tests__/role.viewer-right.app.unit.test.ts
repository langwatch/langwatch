/**
 * Writing a role with the right to look inside personal projects. Who may give it is authz's
 * answer (authz-viewer-right.app.integration.test.ts); this proves the role doors ask it, state
 * who gives it, and never move it on a role somebody holds.
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 * @vitest-environment node
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import {
  type AuthzDefineRoleInput,
  type AuthzFindPermissionsBeyondGiverInput,
  PersonalProjectRightInPersonOnlyError,
} from "@langwatch/authz-contract";
import { ROLE_KIND, type Role, type RoleCaller } from "@langwatch/role-contract";
import { describe, expect, it } from "vitest";

import { MemoryRoleRepository } from "../../repositories/memory/memory.role.repository.ts";
import { MemoryRoleStore } from "../../repositories/memory/memory.role.store.ts";
import { roleTrpcTransport } from "../../transport/role.trpc.ts";
import { createRoleTestApp, testBinding } from "./role.fixture.ts";

const ORG = "org-1";
const RIGHT = "personalProjects:view";
const ADAM: RoleCaller = { id: "adam", givenInPersonBy: "adam" };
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

  return { create, edit, door, written };
}

describe("given an admin who does not hold the right to look inside personal projects", () => {
  describe("when overseer access is on", () => {
    /** @scenario PP28b An admin writes a role with the right only in an opened organisation */
    it.each(["create", "update"] as const)("lets role.%s write it in person", async (name) => {
      const { door, written } = world();

      await door(name, { id: "adam" });

      expect(written).toEqual([expect.objectContaining({ permissions: [RIGHT] })]);
    });

    /** @scenario PP28b An admin writes a role with the right only in an opened organisation */
    it.each(["create", "update"] as const)(
      "refuses role.%s to staff signed in as him",
      async (name) => {
        const { door, written } = world();

        await expect(door(name, { id: "adam", impersonatorId: "staff" })).rejects.toMatchObject({
          code: "personal_project_right_in_person_only",
        });
        expect(written).toEqual([]);
      },
    );

    /** @scenario PP28b An admin writes a role with the right only in an opened organisation */
    it("refuses a key, creating or editing", async () => {
      const { create, edit, written } = world();
      const refusal = { code: "personal_project_right_in_person_only" };

      await expect(create(KEY)).rejects.toMatchObject(refusal);
      await expect(edit({ permissions: ["traces:view", RIGHT] }, KEY)).rejects.toMatchObject(
        refusal,
      );
      expect(written).toEqual([]);
    });
  });

  describe("when overseer access is off", () => {
    /** @scenario PP28b An admin writes a role with the right only in an opened organisation */
    it("refuses him as for any permission he lacks", async () => {
      const { create, edit, written } = world({ isOpen: false });
      const refusal = {
        code: "role_exceeds_caller_permissions",
        meta: { missingPermissions: [RIGHT] },
      };

      await expect(create(ADAM)).rejects.toMatchObject(refusal);
      await expect(edit({ permissions: ["traces:view", RIGHT] })).rejects.toMatchObject(refusal);
      expect(written).toEqual([]);
    });
  });
});

describe("given a role somebody holds", () => {
  describe("when an edit would add or remove the right", () => {
    /** @scenario PP28f Editing a role somebody holds never gives or takes the right */
    it.each([
      { change: "adds", stored: ["traces:view"], permissions: ["traces:view", RIGHT] },
      { change: "removes", stored: ["traces:view", RIGHT], permissions: ["traces:view"] },
    ])("refuses one that $change it, and writes nothing", async ({ stored, permissions }) => {
      const { edit, written } = world({ stored, isHeld: true });

      await expect(edit({ permissions })).rejects.toMatchObject({
        code: "custom_role_in_use",
        bindingCount: 1,
        meta: { attempted: "edit" },
      });
      expect(written).toEqual([]);
    });
  });

  describe("when an edit leaves the right where it is", () => {
    /** @scenario PP28f Editing a role somebody holds never gives or takes the right */
    it("renames it, by a key too and once the organization is closed", async () => {
      const stored = ["traces:view", RIGHT];
      const { edit, written } = world({ stored, isHeld: true, isOpen: false });

      await edit({ name: "Renamed", permissions: stored }, KEY);

      expect(written).toEqual([expect.objectContaining({ name: "Renamed", permissions: stored })]);
    });
  });
});

describe("given a role nobody holds that has the right", () => {
  describe("when a key takes the right out of it", () => {
    /** @scenario PP29 The right can always be taken away */
    it("writes the role without it, also in a closed organization", async () => {
      const { edit, written } = world({ stored: ["traces:view", RIGHT], isOpen: false });

      await edit({ permissions: ["traces:view"] }, KEY);

      expect(written).toEqual([expect.objectContaining({ permissions: ["traces:view"] })]);
    });
  });
});
