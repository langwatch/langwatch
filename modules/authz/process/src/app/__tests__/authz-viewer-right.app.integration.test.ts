/**
 * @vitest-environment node
 * Giving and taking the right to look inside personal projects, through the real doors, with the
 * rows each leaves in the audit log. The memory rows always run; Postgres joins in the integration
 * lane. Writing a role with the right is the role module's: role.viewer-right.app.unit.test.ts.
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 */
import { SYSTEM_ACTORS } from "@langwatch/authorization";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { failureOf, refusalOf } from "./authz-braid-world.fixture.ts";
import { BACKENDS, viewerRightWorld } from "./authz-viewer-right-world.fixture.ts";

type World = Awaited<ReturnType<typeof viewerRightWorld>>;
const RIGHT = "personalProjects:view";

describe.each(BACKENDS)("over $name rows", (backend) => {
  let rows: ReturnType<typeof backend.open>;
  let worlds: World[] = [];

  beforeAll(() => {
    if (!backend.skip) rows = backend.open();
  });
  afterEach(async () => {
    await Promise.all(worlds.map((world) => world.stop()));
    worlds = [];
  });
  afterAll(async () => {
    if (!backend.skip) await rows.close();
  });

  async function acme(state: "never opened" | "opened" = "opened"): Promise<World> {
    const world = await viewerRightWorld(rows);
    worlds.push(world);
    if (state === "opened") world.open();
    return world;
  }

  const toVera = ({ ids, grantOf }: World) => ({
    organizationId: ids.organizationId,
    grant: grantOf({ type: "user", id: ids.vera }, ids.overseer),
  });
  /** Vera holds the role without the right, for a door that swaps it. */
  const readerGrant = (world: World) =>
    world.as(world.ids.adam).createGrant({
      organizationId: world.ids.organizationId,
      grant: world.grantOf({ type: "user", id: world.ids.vera }, world.ids.reader),
    });
  const overseerBinding = ({ ids }: World) => ({
    role: "CUSTOM" as const,
    customRoleId: ids.overseer,
    scopeType: "ORGANIZATION" as const,
    scopeId: ids.organizationId,
  });
  /** Each door that hands a role to somebody, tried by one signed-in caller. */
  const doorsFor = (world: World, caller: ReturnType<World["as"]>, readerId: string) => {
    const { organizationId, vera, overseer } = world.ids;
    return {
      createGrant: () => caller.createGrant(toVera(world)),
      changeGrantRole: () =>
        caller.changeGrantRole({ organizationId, grantId: readerId, roleId: overseer }),
      applyMemberGrants: () =>
        caller.applyMemberGrants({
          organizationId,
          userId: vera,
          bindingIdsToDelete: [],
          bindingsToCreate: [overseerBinding(world)],
        }),
    };
  };
  async function refusalsAt(doors: Record<string, () => Promise<unknown>>) {
    const refusals: Record<string, string | undefined> = {};
    for (const [name, door] of Object.entries(doors)) refusals[name] = await refusalOf(door());
    return refusals;
  }
  const refusedAtEachDoor = (code: string) => ({
    createGrant: code,
    changeGrantRole: code,
    applyMemberGrants: code,
  });

  describe.skipIf(backend.skip)("given Acme is opened", () => {
    describe("when Adam, an admin without the right, gives it in person", () => {
      /** @scenario PP28 An admin gives the right to a person, themselves included */
      it.each(["createGrant", "changeGrantRole", "applyMemberGrants"] as const)(
        "lets %s through, and Vera may look",
        async (door) => {
          const world = await acme();
          const reader = await readerGrant(world);

          await doorsFor(world, world.as(world.ids.adam), reader.id)[door]();

          expect(await world.holders()).toEqual([world.ids.vera]);
          expect(await world.mayLook(world.ids.vera)).toBe(true);
          expect(await world.mayLook(world.ids.adam)).toBe(false);
        },
      );

      /** @scenario PP28 An admin gives the right to a person, themselves included */
      it("lets him give it to himself", async () => {
        const world = await acme();
        const { adam, organizationId, overseer } = world.ids;

        await world.as(adam).createGrant({
          organizationId,
          grant: world.grantOf({ type: "user", id: adam }, overseer),
        });

        expect(await world.mayLook(adam)).toBe(true);
      });
    });

    describe("when anyone else tries to give it", () => {
      /** @scenario PP28c Nobody gives the right through a key, or while signed in as someone else */
      it("refuses staff signed in as Adam at every door, even once Adam holds it", async () => {
        const world = await acme();
        const { adam, staff, organizationId, overseer } = world.ids;
        const reader = await readerGrant(world);
        const doors = doorsFor(world, world.as(adam, staff), reader.id);
        const before = await refusalsAt(doors);
        await world.as(adam).createGrant({
          organizationId,
          grant: world.grantOf({ type: "user", id: adam }, overseer),
        });

        const after = await refusalsAt(doors);

        const refused = refusedAtEachDoor("personal_project_right_in_person_only");
        expect({ before, after }).toEqual({ before: refused, after: refused });
        expect(await world.holders()).toEqual([adam]);
      });

      /** @scenario PP28c Nobody gives the right through a key, or while signed in as someone else */
      it("refuses a key at the REST doors, and a write that says nothing of who gives it", async () => {
        const world = await acme();
        const { adam, organizationId, overseer, vera } = world.ids;
        const reader = await readerGrant(world);
        const { app, byKey } = world;
        const unsaid = {
          caller: { type: "user", id: adam } as const,
          actor: { type: "user", id: adam } as const,
        };
        const binding = overseerBinding(world);

        const refusals = await refusalsAt({
          "POST /grants": () => app.createGrant({ ...toVera(world), ...byKey }),
          "PATCH /grants": () =>
            app.changeGrantRole({ organizationId, grantId: reader.id, roleId: overseer, ...byKey }),
          "POST /role-bindings": () =>
            app.createBinding({ organizationId, userId: vera, ...binding, ...byKey }),
          "PATCH /role-bindings": () =>
            app.updateBinding({
              organizationId,
              bindingId: reader.id,
              role: "CUSTOM",
              customRoleId: overseer,
              ...byKey,
            }),
          "a grant with no giver": () => app.createGrant({ ...toVera(world), ...unsaid }),
          "another module's write": () =>
            app.attachBindings({
              organizationId,
              bindings: [{ ...binding, bindingId: reader.id, principal: { userId: vera } }],
              onDuplicate: "skip",
              ...unsaid,
            }),
        });

        expect(Object.keys(refusals)).toHaveLength(6);
        expect(new Set(Object.values(refusals))).toEqual(
          new Set(["personal_project_right_in_person_only"]),
        );
        expect(await world.holders()).toEqual([]);
      });

      /** @scenario PP28c Nobody gives the right through a key, or while signed in as someone else */
      it("refuses a member at the door, and a request that claims to be in person", async () => {
        const world = await acme();
        const { adam, mia, staff } = world.ids;
        const reader = await readerGrant(world);
        const claimed = { ...toVera(world), givenInPersonBy: adam };

        expect(await refusalsAt(doorsFor(world, world.as(mia), reader.id))).toEqual(
          refusedAtEachDoor("permission_denied"),
        );
        await expect(world.as(adam, staff).createGrant(claimed)).rejects.toThrow("givenInPersonBy");
        expect(await world.holders()).toEqual([]);
      });
    });

    describe("when a key gives Vera a role while the right is being added to it", () => {
      /** Whichever write the database lets in first, the other is refused. */
      const REFUSED_SECOND = {
        give: "personal_project_right_in_person_only",
        edit: "grant_validation_failed",
      } as const;

      /** @scenario PP28f Editing a role somebody holds never gives or takes the right */
      it.each([
        ["the grant is sent first", ["give", "edit"]],
        ["the edit is sent first", ["edit", "give"]],
      ] as const)("lets one of them through, when %s", async (_what, order) => {
        const world = await acme();
        const { adam, organizationId, reader, vera } = world.ids;
        const writes = {
          give: () =>
            world.app.createGrant({
              organizationId,
              grant: world.grantOf({ type: "user", id: vera }, reader),
              ...world.byKey,
            }),
          edit: () =>
            world.app.defineRole({
              organizationId,
              roleId: reader,
              name: "Reader",
              permissions: ["traces:view", RIGHT],
              kind: "custom",
              actor: { type: "user", id: adam },
            }),
        };

        const results = await Promise.allSettled(order.map((name) => writes[name]()));

        const refused = results.flatMap((result, at) =>
          result.status === "rejected" ? [{ name: order[at], reason: result.reason }] : [],
        );
        expect(refused).toHaveLength(1);
        const [{ name, reason } = { name: undefined, reason: undefined }] = refused;
        expect(reason).toMatchObject({ code: name && REFUSED_SECOND[name] });
        expect(await world.mayLook(vera)).toBe(false);
      });
    });

    describe("when Adam offers it to something other than a person", () => {
      /** @scenario PP28e The right goes to a person, on the whole organisation */
      it("refuses a group and a key", async () => {
        const world = await acme();
        const { adam, group, organizationId, otherKey, overseer } = world.ids;
        const caller = world.as(adam);

        for (const principal of [
          { type: "group" as const, id: group },
          { type: "apiKey" as const, id: otherKey },
        ]) {
          const given = caller.createGrant({
            organizationId,
            grant: world.grantOf(principal, overseer),
          });
          expect(await refusalOf(given)).toBe("personal_project_right_people_only");
        }
        expect(await world.holders()).toEqual([]);
      });

      /** @scenario PP28e The right goes to a person, on the whole organisation */
      it.each(["never opened", "opened"] as const)(
        "says so at the group's own door too, which names no giver, %s",
        async (state) => {
          const world = await acme(state);
          const { adam, group, organizationId, reader } = world.ids;
          const held = await world.as(adam).createGrant({
            organizationId,
            grant: world.grantOf({ type: "group", id: group }, reader),
          });
          const byAdam = {
            caller: { type: "user", id: adam } as const,
            actor: { type: "user", id: adam } as const,
          };

          const given = world.app.attachBindings({
            organizationId,
            bindings: [
              { ...overseerBinding(world), bindingId: held.id, principal: { groupId: group } },
            ],
            onDuplicate: "attach",
            ...byAdam,
          });

          expect(await refusalOf(given)).toBe("personal_project_right_people_only");
          expect(await world.holders()).toEqual([]);
        },
      );

      /** @scenario PP28e The right goes to a person, on the whole organisation */
      it("refuses swapping a group's role for it, and a team", async () => {
        const world = await acme();
        const { adam, group, organizationId, overseer, reader, teamId, vera } = world.ids;
        const caller = world.as(adam);
        const held = await caller.createGrant({
          organizationId,
          grant: world.grantOf({ type: "group", id: group }, reader),
        });

        const swapped = caller.changeGrantRole({
          organizationId,
          grantId: held.id,
          roleId: overseer,
        });
        expect(await refusalOf(swapped)).toBe("personal_project_right_people_only");

        const onTeam = caller.createGrant({
          organizationId,
          grant: {
            principal: { type: "user", id: vera },
            roleId: overseer,
            scope: { type: "team", id: teamId },
          },
        });

        expect(await refusalOf(onTeam)).toBe("grant_scope_not_allowed");
        expect(await world.holders()).toEqual([]);
      });
    });
  });

  describe.skipIf(backend.skip)("given Acme is not opened, or is closed again", () => {
    /** @scenario PP28d Nobody gives the right before the organisation is opened, or once closed */
    it.each(["never opened", "closed again"])("refuses Adam at every door, %s", async (state) => {
      const world = await acme("never opened");
      if (state === "closed again") {
        world.open();
        world.close();
      }
      const { adam, organizationId, overseer } = world.ids;
      const reader = await readerGrant(world);
      const caller = world.as(adam);
      const toHimself = () =>
        caller.createGrant({
          organizationId,
          grant: world.grantOf({ type: "user", id: adam }, overseer),
        });

      for (const door of [...Object.values(doorsFor(world, caller, reader.id)), toHimself]) {
        expect(await failureOf(door())).toMatchObject({
          code: "grant_exceeds_caller_permissions",
          meta: { missingPermissions: [RIGHT] },
        });
      }
      expect(await world.holders()).toEqual([]);
      expect(await caller.arePersonalProjectsOpen({ organizationId })).toEqual({ isOpen: false });
    });
  });

  describe.skipIf(backend.skip)("given Adam does not hold the right", () => {
    /** @scenario PP26b An admin can still make an admin */
    it.each(["never opened", "opened"] as const)("still makes Mia an admin, %s", async (state) => {
      const world = await acme(state);
      const { adam, mia, organizationId } = world.ids;

      const grant = await world.as(adam).createGrant({
        organizationId,
        grant: world.grantOf({ type: "user", id: mia }, "admin"),
      });

      expect(grant).toMatchObject({ principal: { id: mia }, role: { id: "admin" } });
      expect(await world.mayLook(mia)).toBe(false);
    });
  });

  describe.skipIf(backend.skip)("given Vera holds the right", () => {
    async function acmeWithVera() {
      const world = await acme();
      const grant = await world.as(world.ids.adam).createGrant(toVera(world));
      return { world, grantId: grant.id };
    }
    const takings = {
      "Adam revokes it": ({ world, grantId }) =>
        world.as(world.ids.adam).revokeGrant({ organizationId: world.ids.organizationId, grantId }),
      "staff signed in as Adam revoke it": ({ world, grantId }) =>
        world
          .as(world.ids.adam, world.ids.staff)
          .revokeGrant({ organizationId: world.ids.organizationId, grantId }),
      "Adam swaps her to another role": ({ world, grantId }) =>
        world.as(world.ids.adam).changeGrantRole({
          organizationId: world.ids.organizationId,
          grantId,
          roleId: world.ids.reader,
        }),
      "Adam saves her access without it": ({ world, grantId }) =>
        world.as(world.ids.adam).applyMemberGrants({
          organizationId: world.ids.organizationId,
          userId: world.ids.vera,
          bindingIdsToDelete: [grantId],
          bindingsToCreate: [],
        }),
      "an organisation key revokes it": ({ world, grantId }) =>
        world.app.revokeGrant({
          organizationId: world.ids.organizationId,
          grantId,
          ...world.byKey,
        }),
      "the directory sync removes her": ({ world, grantId }) =>
        world.app.offboardMember({
          organizationId: world.ids.organizationId,
          userId: world.ids.vera,
          revokedGrantIds: [grantId],
          actor: { type: "system", id: SYSTEM_ACTORS.scim },
        }),
    } satisfies Record<string, (held: { world: World; grantId: string }) => Promise<unknown>>;

    describe.each(["opened", "closed again"])("when Acme is %s", (state) => {
      /** @scenario PP29 The right can always be taken away */
      it.each(Object.entries(takings))("ends it when %s", async (_how, take) => {
        const held = await acmeWithVera();
        if (state === "closed again") held.world.close();
        expect(await held.world.mayLook(held.world.ids.vera)).toBe(true);

        await take(held);

        expect(await held.world.mayLook(held.world.ids.vera)).toBe(false);
        expect(await held.world.holders()).toEqual([]);
      });
    });
  });

  describe.skipIf(backend.skip)("given the rows giving and taking leave", () => {
    /** The rows once `count` have landed, each delivered after its grant. */
    async function rightRows(world: World, count: number) {
      await vi.waitFor(async () => expect(await world.rightRows()).toHaveLength(count), 5_000);
      return world.rightRows();
    }

    /** @scenario PP30 Giving and taking the right each leave a row */
    it("names who gave and took it, whose it is and the role, and a self-gift as one", async () => {
      const world = await acme();
      const { adam, organizationId, overseer, reader, vera } = world.ids;
      const caller = world.as(adam);
      const { id: grantId } = await caller.createGrant(toVera(world));
      await rightRows(world, 1);
      await caller.changeGrantRole({ organizationId, grantId, roleId: reader });
      await rightRows(world, 2);
      await caller.changeGrantRole({ organizationId, grantId, roleId: overseer });
      await rightRows(world, 3);
      await caller.revokeGrant({ organizationId, grantId });
      await rightRows(world, 4);
      const own = await caller.createGrant({
        organizationId,
        grant: world.grantOf({ type: "user", id: adam }, overseer),
      });

      const role = { roleId: overseer, roleName: "Overseer" };
      const forVera = { userId: adam, targetId: vera, metadata: { grantId, ...role } };
      expect(await rightRows(world, 5)).toEqual([
        { action: "personal_project.right_given", ...forVera },
        { action: "personal_project.right_taken", ...forVera },
        { action: "personal_project.right_given", ...forVera },
        { action: "personal_project.right_taken", ...forVera },
        {
          action: "personal_project.right_given",
          userId: adam,
          targetId: adam,
          metadata: { grantId: own.id, ...role, selfGiven: true },
        },
      ]);
    });

    /** @scenario PP30 Giving and taking the right each leave a row */
    it("names the key and the directory sync that took it", async () => {
      const world = await acme();
      const { adam, key, organizationId, vera } = world.ids;
      const byKey = await world.as(adam).createGrant(toVera(world));
      await rightRows(world, 1);
      await world.app.revokeGrant({ organizationId, grantId: byKey.id, ...world.byKey });
      await rightRows(world, 2);
      const bySync = await world.as(adam).createGrant(toVera(world));
      await rightRows(world, 3);
      await world.app.offboardMember({
        organizationId,
        userId: vera,
        revokedGrantIds: [bySync.id],
        actor: { type: "system", id: SYSTEM_ACTORS.scim },
      });

      const taken = (await rightRows(world, 4)).filter(({ action }) => action.endsWith("taken"));
      expect(taken).toMatchObject([
        {
          userId: `apikey:${key}`,
          targetId: vera,
          metadata: { by: "API key", apiKeyId: key, apiKeyName: "Directory cleanup" },
        },
        { userId: null, targetId: vera, metadata: { by: "directory sync" } },
      ]);
    });

    /** @scenario PP30 Giving and taking the right each leave a row */
    it("keeps the role's name after a rename and a deletion, and adds none on redelivery", async () => {
      const world = await acme();
      const { adam, organizationId, overseer } = world.ids;
      const actor = { type: "user", id: adam } as const;
      const { id: grantId } = await world.as(adam).createGrant(toVera(world));
      await rightRows(world, 1);
      await world.as(adam).revokeGrant({ organizationId, grantId });
      const before = await rightRows(world, 2);
      await world.app.defineRole({
        organizationId,
        roleId: overseer,
        name: "Renamed",
        permissions: [RIGHT],
        kind: "custom",
        actor,
      });
      await world.app.deleteRole({ organizationId, roleId: overseer, actor });

      expect(await world.redeliver(grantId)).toBe(2);

      expect(await world.rightRows()).toEqual(before);
      expect(before.map(({ metadata }) => metadata)).toEqual(
        Array.from({ length: 2 }, () => expect.objectContaining({ roleName: "Overseer" })),
      );
    });

    /** @scenario PP30 Giving and taking the right each leave a row */
    it("keeps the taking of the right when the role loses it before the row is written", async () => {
      const world = await acme();
      const { adam, organizationId, overseer } = world.ids;
      const { id: grantId } = await world.as(adam).createGrant(toVera(world));
      await rightRows(world, 1);
      await world.as(adam).revokeGrant({ organizationId, grantId });
      const before = await rightRows(world, 2);
      await world.app.defineRole({
        organizationId,
        roleId: overseer,
        name: "Reader now",
        permissions: ["traces:view"],
        kind: "custom",
        actor: { type: "user", id: adam },
      });

      const late = await world.rowsFromEvents(grantId);

      expect(before).toHaveLength(2);
      expect(late).toEqual([
        ["personal_project.right_given", "Overseer"],
        ["personal_project.right_taken", "Overseer"],
      ]);
    });

    /** @scenario PP30b A change to a role without the right leaves the rows it always left */
    it("writes only the grant's own rows for a role without the right", async () => {
      const world = await acme();
      const { adam, organizationId } = world.ids;
      const seeded = 4;
      const landed = (count: number) =>
        vi.waitFor(async () => expect(await world.auditActions()).toHaveLength(count), 5_000);
      await landed(seeded);
      const grant = await readerGrant(world);
      await world.as(adam).revokeGrant({ organizationId, grantId: grant.id });

      await landed(seeded + 2);
      expect((await world.auditActions()).slice(seeded)).toEqual([
        "authz.grants.attach",
        "authz.grants.revoke",
      ]);
    });
  });
});
