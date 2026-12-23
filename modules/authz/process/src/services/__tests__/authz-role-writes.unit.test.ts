/**
 * Whether anybody has a role, and saving what it carries, as one step: every door that gives a
 * role is tried exactly between the two, and with a projection that lands late.
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 */
import { nowInstant } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import type { AuthzGrantsService } from "../authz-grants.service.ts";
import {
  ADAM,
  GROUP,
  KEY,
  ORG,
  READER,
  READER_GRANT,
  RIGHT,
  ROLE,
  roleWritesWorld,
  TEAM,
  VERA,
} from "./support/authz-role-writes-world.fixture.ts";

const PLAIN = ["traces:view"];
const REFUSED = { code: "grant_validation_failed" };
const NOT_CONFIRMED = { code: "authz_grant_not_confirmed" };
const caller = { type: "user", id: "user_adam" } as const;
const system = { type: "system" } as const;
const custom = { role: "CUSTOM", customRoleId: ROLE } as const;
const wholeOrganization = { scopeType: "ORGANIZATION", scopeId: ORG } as const;
const SUPPORT = { organizationId: ORG, roleId: ROLE };
const oneTeam = { scopeType: "TEAM", scopeId: TEAM } as const;

type Binding = Parameters<AuthzGrantsService["attachBindings"]>[0]["bindings"][number];
type Attach = Omit<Partial<Parameters<AuthzGrantsService["attachBindings"]>[0]>, "bindings">;

function attach(
  grants: AuthzGrantsService,
  binding: Partial<Binding> = {},
  overrides: Attach = {},
): Promise<unknown> {
  return grants.attachBindings({
    organizationId: ORG,
    bindings: [
      {
        bindingId: "grant_1",
        principal: { userId: VERA },
        ...custom,
        ...wholeOrganization,
        ...binding,
      },
    ],
    caller: system,
    actor: ADAM,
    onDuplicate: "skip",
    ...overrides,
  });
}

/** Every door a role is given through, at every scope and to every kind of holder. */
const GIFTS: Record<string, (grants: AuthzGrantsService) => Promise<unknown>> = {
  "a grant to a person on the whole organisation": (grants) => attach(grants),
  "an invitation to a team": (grants) => attach(grants, oneTeam, { source: "invite" }),
  "the directory sync, to a group": (grants) =>
    attach(grants, { principal: { groupId: GROUP } }, { source: "scim" }),
  "the directory sync, to a group on a team": (grants) =>
    attach(grants, { principal: { groupId: GROUP }, ...oneTeam }, { source: "scim" }),
  "a grant to an API key": (grants) => attach(grants, { principal: { apiKeyId: KEY } }),
  "a gift nobody waits for": (grants) =>
    attach(grants, {}, { awaitProjection: false, requireProjection: false }),
  "a swap of a binding's role": (grants) =>
    grants.changeBindingRole({
      organizationId: ORG,
      bindingId: READER_GRANT,
      ...custom,
      caller: system,
      actor: ADAM,
    }),
  "a new binding of a group": (grants) =>
    grants.createBinding({
      organizationId: ORG,
      groupId: GROUP,
      ...custom,
      ...wholeOrganization,
      caller,
      actor: ADAM,
    }),
  "a change of a binding": (grants) =>
    grants.updateBinding({
      organizationId: ORG,
      bindingId: READER_GRANT,
      ...custom,
      caller,
      actor: ADAM,
    }),
  "a member's access, saved with a team": (grants) =>
    grants.applyMemberBindings({
      organizationId: ORG,
      userId: VERA,
      bindingIdsToDelete: [],
      bindingsToCreate: [{ ...custom, ...oneTeam }],
      caller,
      actor: ADAM,
    }),
  "a grant to a group": (grants) =>
    grants.createGrant({
      organizationId: ORG,
      grant: {
        principal: { type: "group", id: GROUP },
        roleId: ROLE,
        scope: { type: "organization", id: ORG },
      },
      caller,
      actor: ADAM,
    }),
  "a change of a grant's role": (grants) =>
    grants.changeGrantRole({
      organizationId: ORG,
      grantId: READER_GRANT,
      roleId: ROLE,
      caller,
      actor: ADAM,
    }),
  "an attach to a group": (grants) =>
    grants.attach({
      actor: { userId: caller.id },
      who: { type: "group", id: GROUP },
      role: { customRoleId: ROLE },
      where: { type: "organization", id: ORG },
    }),
  "an update of a role": (grants) =>
    grants.update({
      actor: { userId: caller.id },
      bindingId: READER_GRANT,
      organizationId: ORG,
      role: { customRoleId: ROLE },
    }),
  "a replacement by a team grant": (grants) =>
    grants.replace({
      actor: { userId: caller.id },
      who: { type: "user", id: VERA },
      from: { type: "organization", id: ORG },
      to: { type: "team", id: TEAM, organizationId: ORG },
      role: { customRoleId: ROLE },
    }),
};

/** Long enough for a write that waits for nothing to be sent and to land. */
const aMoment = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("given a role nobody has", () => {
  describe("when it is given between the look for holders and the save", () => {
    /** @scenario PP28k Giving a role and changing it never cross */
    it.each(Object.entries(GIFTS))("saves before anybody holds it: %s", async (_door, give) => {
      const world = await roleWritesWorld({ permissions: PLAIN });
      await attach(world.giving, { bindingId: READER_GRANT, customRoleId: READER });
      const gifts: Promise<unknown>[] = [];
      world.behindRead("findLiveGrantIds", async () => {
        gifts.push(give(world.giving).catch((error: unknown) => error));
        await aMoment();
      });

      await world.save([...PLAIN, RIGHT]);
      await Promise.all(gifts);

      expect(gifts).toHaveLength(1);
      expect(world.holdersAtSave).toEqual([[]]);
    });
  });

  describe("when a caller who may not give the right gives it at that moment", () => {
    /** @scenario PP28k Giving a role and changing it never cross */
    it("refuses the gift for what the role holds once it is saved", async () => {
      const world = await roleWritesWorld({ permissions: PLAIN });
      const gifts: Promise<unknown>[] = [];
      world.behindRead("findLiveGrantIds", async () => {
        const gift = world.giving.createBinding({
          organizationId: ORG,
          userId: VERA,
          ...custom,
          ...wholeOrganization,
          caller,
          actor: ADAM,
        });
        gifts.push(gift.catch((error: unknown) => error));
        await aMoment();
      });

      await world.save([...PLAIN, RIGHT]);

      expect(await Promise.all(gifts)).toMatchObject([
        { code: "grant_exceeds_caller_permissions", meta: { missingPermissions: [RIGHT] } },
      ]);
      expect(world.holders()).toEqual([]);
    });
  });

  describe("when an API key's own role is given to it", () => {
    it("takes no lock", async () => {
      const world = await roleWritesWorld({ permissions: PLAIN });
      const withRoleLocks = vi.spyOn(world.repositories.braidLocks, "withRoleLocks");
      const own = `apikey:${KEY}`;
      await world.giving.defineRole({
        organizationId: ORG,
        roleId: own,
        name: own,
        permissions: PLAIN,
        kind: "system_api_key",
        actor: ADAM,
      });

      await attach(world.giving, { principal: { apiKeyId: KEY }, customRoleId: own });

      expect(withRoleLocks).not.toHaveBeenCalled();
    });
  });
});

describe.each([
  { change: "adds the right to", before: PLAIN, after: [...PLAIN, RIGHT] },
  { change: "takes the right out of", before: [...PLAIN, RIGHT], after: PLAIN },
])("given Adam $change a role on its way to Vera", ({ before, after }) => {
  /** @scenario PP28j A role on its way to somebody counts as held */
  it.each(["findGrantHeads", "findLiveGrantIds"] as const)(
    "refuses him when it lands right behind %s",
    async (read) => {
      const world = await roleWritesWorld({ permissions: before });
      world.hold();
      await expect(attach(world.giving)).rejects.toMatchObject(NOT_CONFIRMED);
      world.unhold();
      world.behindRead(read, async () => world.landNext());

      await expect(world.save(after)).rejects.toMatchObject(REFUSED);

      await world.landNext();
      expect(world.holders()).toEqual([VERA]);
      expect(world.rolePermissions()).toEqual(before);
    },
  );

  /** @scenario PP28j A role on its way to somebody counts as held */
  it("refuses him when nobody waited for it, and lets him once it is taken away", async () => {
    const world = await roleWritesWorld({ permissions: before });
    world.hold();
    await attach(world.giving, {}, { awaitProjection: false, requireProjection: false });
    world.unhold();

    await expect(world.save(after)).rejects.toMatchObject(REFUSED);
    await world.landNext();
    await expect(world.save(after)).rejects.toMatchObject(REFUSED);
    await world.giving.revokeBindings({
      organizationId: ORG,
      bindingIds: ["grant_1"],
      actor: ADAM,
    });
    await world.save(after);

    expect(world.rolePermissions()).toEqual(after);
  });

  /** @scenario PP28j A role on its way to somebody counts as held */
  it.each([
    { when: "in the millisecond her grant was made", laterMs: 0 },
    { when: "a millisecond after her grant was made", laterMs: 1 },
  ])("refuses him while it reaches Vera by a swap $when", async ({ laterMs }) => {
    const world = await roleWritesWorld({ permissions: before });
    await attach(world.giving, { bindingId: READER_GRANT, customRoleId: READER });
    world.advance(laterMs);
    world.hold();
    const swap = world.giving.changeBindingRole({
      organizationId: ORG,
      bindingId: READER_GRANT,
      ...custom,
      caller: system,
      actor: ADAM,
    });
    await expect(swap).rejects.toMatchObject(NOT_CONFIRMED);
    world.unhold();

    await expect(world.save(after)).rejects.toMatchObject(REFUSED);

    await world.landNext();
    expect(world.holders()).toEqual([VERA]);
    expect(world.rolePermissions()).toEqual(before);
    // Once it has landed she holds the role, and nothing of it is on its way any more.
    await expect(world.save(after)).rejects.toMatchObject(REFUSED);
    expect(await world.repositories.roleWrites.findByRole(SUPPORT)).toEqual([]);
  });

  /** @scenario PP28j A role on its way to somebody counts as held */
  it("refuses him while a second gift of it waits, the first one landed and revoked", async () => {
    const world = await roleWritesWorld({ permissions: before });
    world.hold();
    await expect(attach(world.giving)).rejects.toMatchObject(NOT_CONFIRMED);
    await expect(attach(world.giving, { bindingId: "grant_2" })).rejects.toMatchObject(
      NOT_CONFIRMED,
    );
    world.unhold();
    await world.landNext();
    await world.giving.revokeBindings({
      organizationId: ORG,
      bindingIds: ["grant_1"],
      actor: ADAM,
    });

    await expect(world.save(after)).rejects.toMatchObject(REFUSED);

    await world.landNext();
    expect(world.holders()).toEqual([VERA]);
    expect(world.rolePermissions()).toEqual(before);
  });

  /** @scenario PP28j A role on its way to somebody counts as held */
  it("refuses him when it cannot be read what is on its way", async () => {
    const world = await roleWritesWorld({ permissions: before });
    vi.spyOn(world.repositories.roleWrites, "findByRole").mockRejectedValue(new Error("down"));

    await expect(world.save(after)).rejects.toThrow("down");

    expect(world.rolePermissions()).toEqual(before);
  });

  /** @scenario PP28j A role on its way to somebody counts as held */
  it("refuses him while an old binding of it still waits to be imported", async () => {
    const world = await roleWritesWorld({ permissions: before });
    world.memory.bindings.push({
      id: "old_binding",
      organizationId: ORG,
      userId: VERA,
      groupId: null,
      apiKeyId: null,
      ...custom,
      ...wholeOrganization,
      createdAt: nowInstant(),
    });

    await expect(world.save(after)).rejects.toMatchObject(REFUSED);

    expect(world.rolePermissions()).toEqual(before);
  });

  /** @scenario PP29 The right can always be taken away */
  it("counts Vera until her revoke is sent, and not while it waits to land", async () => {
    const world = await roleWritesWorld({ permissions: before });
    await attach(world.giving);
    const release = world.stall("revokeGrant");
    const revoke = world.giving.revokeBindings({
      organizationId: ORG,
      bindingIds: ["grant_1"],
      actor: ADAM,
    });

    await expect(world.save(after)).rejects.toMatchObject(REFUSED);
    world.hold();
    release();
    await revoke;
    world.unhold();
    await world.save(after);

    expect(world.waiting()).toBe(1);
    expect(world.rolePermissions()).toEqual(after);
  });

  /** @scenario PP28l A role whose change is on its way is not given yet */
  it("gives it to nobody while his change waits, and gives it once that has landed", async () => {
    const world = await roleWritesWorld({ permissions: before });
    world.hold();
    await expect(world.save(after)).rejects.toMatchObject(NOT_CONFIRMED);

    await expect(attach(world.giving)).rejects.toMatchObject(REFUSED);
    expect(world.waiting()).toBe(1);

    world.unhold();
    await world.landNext();
    await attach(world.giving);
    expect(world.rolePermissions()).toEqual(after);
    expect(world.holders()).toEqual([VERA]);
  });

  it("gives it when his waiting change is as old as the last save and can never land", async () => {
    const world = await roleWritesWorld({ permissions: before });
    await world.save(before, { name: "Support team" });
    world.hold();
    await expect(world.save(after)).rejects.toMatchObject(NOT_CONFIRMED);
    world.unhold();

    await attach(world.giving);

    expect(world.holders()).toEqual([VERA]);
    expect(await world.repositories.roleWrites.findByRole(SUPPORT)).toEqual([]);
    await world.landNext();
    expect(world.rolePermissions()).toEqual(before);
  });
});
