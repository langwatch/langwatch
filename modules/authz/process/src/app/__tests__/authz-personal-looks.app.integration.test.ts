/** @vitest-environment node */
/**
 * The record of looks inside personal projects, and what an aggregate, a braid and a public link
 * open there, asked as the doors ask, over the memory rows and in the integration lane Postgres.
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 */
import { PermissionDeniedError } from "@langwatch/authorization";
import { PersonalProjectLookNotRecordedError } from "@langwatch/authz-contract";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { READ_AUDIT_WINDOW_MS } from "../../features/read-audit/services/authz-read-audit-window.service.ts";
import { STAFF_KEY_LABEL } from "../../services/authz-personal-project-look.service.ts";
import { BACKENDS, personalLooksWorld, type State } from "./authz-personal-looks-world.fixture.ts";

type World = Awaited<ReturnType<typeof personalLooksWorld>>;
const STATES: readonly State[] = ["off", "on"];

describe.each(BACKENDS)("over $name rows", (backend) => {
  let rows: ReturnType<typeof backend.open>;

  beforeAll(() => {
    if (!backend.skip) rows = backend.open();
  });
  beforeEach(() => {
    // The middle of a window, so no test runs across its edge.
    vi.useFakeTimers({ toFake: ["Date"] });
    const opened = Math.floor(Date.now() / READ_AUDIT_WINDOW_MS) * READ_AUDIT_WINDOW_MS;
    vi.setSystemTime(opened + READ_AUDIT_WINDOW_MS / 2);
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  afterAll(async () => {
    if (!backend.skip) await rows.close();
  });

  async function acme(state: State): Promise<World> {
    const world = await personalLooksWorld(rows);
    if (state === "on") world.turn(state);
    return world;
  }

  describe.skipIf(backend.skip)("when somebody looks inside a personal project", () => {
    type Look = {
      who: string;
      state: State;
      because: string;
      look: (world: World) => Promise<unknown>;
      by: (ids: World["ids"]) => Record<string, unknown>;
      named?: (ids: World["ids"]) => Record<string, unknown>;
      into?: (ids: World["ids"]) => { projectId: string; ownerUserIds: string[] };
    };
    const LOOKS: Look[] = [
      {
        who: "Vera, by the right",
        state: "on",
        because: "right",
        look: ({ ids, readAs }) => readAs(ids.vera, ids.olives),
        by: (ids) => ({ userId: ids.vera }),
      },
      {
        who: "Ada, an admin who holds the right",
        state: "on",
        because: "right",
        look: ({ ids, readAs }) => readAs(ids.ada, ids.olives),
        by: (ids) => ({ userId: ids.ada }),
      },
      {
        who: "Adam, an admin",
        state: "on",
        because: "admin",
        look: ({ ids, readAs }) => readAs(ids.adam, ids.olives),
        by: (ids) => ({ userId: ids.adam }),
      },
      {
        who: "Ada's own key",
        state: "on",
        because: "right",
        look: ({ ids, readByKey }) => readByKey({ id: ids.adaKey, userId: ids.ada }, ids.olives),
        by: (ids) => ({ userId: ids.ada }),
        named: (ids) => ({ channel: "api", apiKeyId: ids.adaKey, apiKeyName: "Desk" }),
      },
      {
        who: "Adam's own key",
        state: "on",
        because: "admin",
        look: ({ ids, readByKey }) => readByKey({ id: ids.adamKey, userId: ids.adam }, ids.olives),
        by: (ids) => ({ userId: ids.adam }),
        named: (ids) => ({ channel: "api", apiKeyId: ids.adamKey, apiKeyName: "Reports" }),
      },
      {
        who: "a key with no user, by a grant on a project whose owner is not clear",
        state: "on",
        because: "direct-grant",
        look: ({ ids, readByKey }) => readByKey({ id: ids.serviceKey, userId: null }, ids.nobodys),
        by: (ids) => ({ userId: `apikey:${ids.serviceKey}` }),
        named: (ids) => ({ channel: "api", apiKeyId: ids.serviceKey, apiKeyName: "Pipeline" }),
        into: (ids) => ({ projectId: ids.nobodys, ownerUserIds: [] }),
      },
      {
        who: "a LangWatch staff access key, by such a grant",
        state: "on",
        because: "direct-grant",
        look: ({ ids, readByKey }) => readByKey({ id: ids.staffKey, userId: null }, ids.nobodys),
        by: (ids) => ({ userId: `apikey:${ids.staffKey}` }),
        named: (ids) => ({
          channel: "api",
          apiKeyId: ids.staffKey,
          staffPrincipal: STAFF_KEY_LABEL,
        }),
        into: (ids) => ({ projectId: ids.nobodys, ownerUserIds: [] }),
      },
      {
        who: "Hugo, by a grant on a project whose owner is not clear",
        state: "off",
        because: "direct-grant",
        look: ({ ids, readAs }) => readAs(ids.hugo, ids.nobodys),
        by: (ids) => ({ userId: ids.hugo }),
        into: (ids) => ({ projectId: ids.nobodys, ownerUserIds: [] }),
      },
      {
        who: "Hugo, by a grant on a project whose owner is not clear, access on",
        state: "on",
        because: "direct-grant",
        look: ({ ids, readAs }) => readAs(ids.hugo, ids.nobodys),
        by: (ids) => ({ userId: ids.hugo }),
        into: (ids) => ({ projectId: ids.nobodys, ownerUserIds: [] }),
      },
    ];

    /** @scenario "PP18 One look writes one row" */
    /** @scenario "PP18c The record never holds what was seen" */
    it.each(LOOKS)("is one row for $who, and says nothing of what was read", async (each) => {
      const world = await acme(each.state);
      const { ids } = world;

      await expect(each.look(world)).resolves.not.toBe("refused");
      await each.look(world);

      const { projectId, ownerUserIds } = each.into?.(ids) ?? {
        projectId: ids.olives,
        ownerUserIds: [ids.olive],
      };
      expect(await world.looks()).toEqual([
        {
          ...each.by(ids),
          organizationId: ids.organizationId,
          projectId,
          metadata: {
            because: each.because,
            permission: "traces:view",
            projectIds: [projectId],
            ownerUserIds,
            ...each.named?.(ids),
          },
        },
      ]);
    });

    /** @scenario "PP18 One look writes one row" */
    it("is one row for a read over many projects, naming the personal ones among them", async () => {
      const world = await acme("on");
      const { ids, app } = world;
      const { organizationId } = ids;

      await app.recordPersonalProjectLooks({
        organizationId,
        principal: { type: "user", id: ids.adam },
        projectIds: [ids.olives, ids.nobodys, ids.adams, ids.shop],
        permission: "analytics:view",
        impersonatorId: null,
      });

      expect(await world.looks()).toEqual([
        {
          userId: ids.adam,
          organizationId,
          projectId: null,
          metadata: {
            because: "admin",
            permission: "analytics:view",
            projectIds: [ids.nobodys, ids.olives].toSorted(),
            ownerUserIds: [ids.olive],
          },
        },
      ]);
    });

    /** @scenario "PP18 One look writes one row" */
    it("is one row for an aggregate, naming the personal projects it opens", async () => {
      const world = await acme("on");
      const { ids } = world;

      await world.readAs(ids.adam, ids.aggregate);
      await world.readAs(ids.adam, ids.aggregate);

      const looks = await world.looks();
      expect(looks).toHaveLength(1);
      expect(looks[0]?.metadata).toMatchObject({
        because: "admin",
        projectIds: [ids.nobodys, ids.olives].toSorted(),
      });
    });

    /** @scenario "PP18 One look writes one row" */
    it("is the same row when a second process answers the same look", async () => {
      const world = await acme("on");
      const { ids } = world;

      await world.readAs(ids.adam, ids.olives);
      await world.readAs(ids.adam, ids.olives, { asked: world.startProcess() });

      expect(await world.looks()).toHaveLength(1);
    });

    /** @scenario "PP18f Another reason, or our staff, is a look of its own" */
    it("is a row more for staff acting as the same person", async () => {
      const world = await acme("on");
      const { ids } = world;

      await world.readAs(ids.ada, ids.olives);
      await world.readAs(ids.ada, ids.olives, { impersonatorId: ids.staff });

      const found = (await world.looks()).map(({ userId, metadata }) => ({ userId, metadata }));
      const row = { projectIds: [ids.olives], ownerUserIds: [ids.olive] };
      const right = { ...row, because: "right", permission: "traces:view" };
      expect(found).toHaveLength(2);
      expect(found).toEqual(
        expect.arrayContaining([
          { userId: ids.ada, metadata: right },
          { userId: ids.ada, metadata: { ...right, impersonatorId: ids.staff } },
        ]),
      );
    });

    /** @scenario "PP18d A staff member acting as an admin is named in the record" */
    it("names the staff member with the person they act as, the owner included", async () => {
      const world = await acme("on");
      const { ids } = world;

      await world.readAs(ids.adam, ids.olives, { impersonatorId: ids.staff });
      await world.readAs(ids.olive, ids.olives, { impersonatorId: ids.staff });

      const found = await world.looks();
      expect(found).toHaveLength(2);
      expect(found).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            userId: ids.adam,
            metadata: expect.objectContaining({ because: "admin", impersonatorId: ids.staff }),
          }),
          expect.objectContaining({
            userId: ids.olive,
            metadata: expect.objectContaining({ because: "own", impersonatorId: ids.staff }),
          }),
        ]),
      );
    });

    /** @scenario "PP18b What is not a look writes no row" */
    it("is not written for the owner, a refusal, a sent trace or a picker", async () => {
      const world = await acme("on");
      const { ids, app } = world;
      const { organizationId } = ids;

      await expect(world.readAs(ids.olive, ids.olives)).resolves.toEqual([ids.olives]);
      await world.readByKey({ id: ids.oliveKey, userId: ids.olive }, ids.olives);
      await world.readAs(ids.adam, ids.shop);
      for (const refused of [ids.mia, ids.hugo]) {
        await expect(world.readAs(refused, ids.olives)).resolves.toBe("refused");
      }
      for (const id of [ids.serviceKey, ids.staffKey]) {
        await expect(world.readByKey({ id, userId: null }, ids.olives)).resolves.toBe("refused");
      }
      await expect(
        app.hasApiKeyPermission({
          apiKeyId: ids.serviceKey,
          userId: null,
          organizationId,
          scope: { type: "project", id: ids.olives, teamId: `${ids.olives}_team` },
          permission: "traces:create",
        }),
      ).resolves.toBe(true);
      const picker = await app.canBatchByIds({
        principal: { type: "user", id: ids.adam },
        permission: "project:view",
        organizationId,
        teams: [],
        projects: [{ projectId: ids.olives }],
      });

      expect(picker.projects.get(ids.olives)).toBe(true);
      expect(await world.looks()).toEqual([]);
    });
  });

  describe.skipIf(backend.skip)("when the row cannot be written", () => {
    /** @scenario "PP19 A look that cannot be recorded is refused" */
    it("refuses a look by the right, by a person or a key", async () => {
      const world = await acme("on");
      const { ids } = world;
      world.breakAuditLog();

      await expect(world.readAs(ids.vera, ids.olives)).rejects.toBeInstanceOf(
        PersonalProjectLookNotRecordedError,
      );
      await expect(
        world.readByKey({ id: ids.adaKey, userId: ids.ada }, ids.olives),
      ).rejects.toBeInstanceOf(PersonalProjectLookNotRecordedError);
    });

    /** @scenario "PP19 A look that cannot be recorded is refused" */
    it("refuses a look by a direct grant while overseer access is off", async () => {
      const world = await acme("off");
      world.breakAuditLog();

      await expect(world.readAs(world.ids.hugo, world.ids.nobodys)).rejects.toBeInstanceOf(
        PersonalProjectLookNotRecordedError,
      );
    });

    /** @scenario "PP19b With overseer access on, an admin's look goes ahead without its row" */
    it("lets an admin and an aggregate's reader look while it is on, with no row", async () => {
      const world = await acme("on");
      const { ids } = world;
      world.breakAuditLog();

      await expect(world.readAs(ids.adam, ids.olives)).resolves.toEqual([ids.olives]);
      await expect(world.readAs(ids.adam, ids.aggregate)).resolves.toContain(ids.olives);
      expect(await world.looks()).toEqual([]);
    });

    /** @scenario "PP19 A look that cannot be recorded is refused" */
    it("still takes a sent trace and the owner's read, and records the next look", async () => {
      const world = await acme("on");
      const { ids, app } = world;
      world.breakAuditLog();
      await world.readAs(ids.vera, ids.olives).catch(() => undefined);

      await expect(world.readAs(ids.olive, ids.olives)).resolves.toEqual([ids.olives]);
      await expect(
        app.checkByIds({
          principal: { type: "apiKey", id: ids.serviceKey },
          permission: "traces:create",
          projectId: ids.olives,
        }),
      ).resolves.toMatchObject({ allowed: true });

      world.mendAuditLog();
      await expect(world.readAs(ids.vera, ids.olives)).resolves.toEqual([ids.olives]);
      expect(await world.looks()).toHaveLength(1);
    });
  });

  describe.skipIf(backend.skip)(
    "when somebody reads an aggregate over the personal projects",
    () => {
      const membersFor = async (
        world: World,
        principal: Parameters<World["grantsFor"]>[0],
        apiKeyId?: string,
      ) =>
        (await world.grantsFor(principal, world.ids.aggregate, apiKeyId))
          .map(({ projectId }) => projectId)
          .toSorted((a, b) => Number(a > b) - Number(a < b));

      /** @scenario "PP06c An aggregate opens to each reader the personal projects they may see" */
      it.each(STATES)("follows the rule for an admin and for a custom role: %s", async (state) => {
        const world = await acme(state);
        const { adam, ada, mia, adams, nobodys, olives } = world.ids;
        const all = [adams, nobodys, olives].toSorted();
        const isOn = state === "on";

        expect(await membersFor(world, { type: "user", id: adam })).toEqual(isOn ? all : [adams]);
        expect(await membersFor(world, { type: "user", id: ada })).toEqual(isOn ? all : []);
        expect(await membersFor(world, { type: "user", id: mia })).toEqual([]);
      });

      /** @scenario "PP06c An aggregate opens to each reader the personal projects they may see" */
      it("is judged by the key a person's request came in on, never by the person", async () => {
        const world = await acme("off");
        const { ada, adam, adaKey, adaKeyByAdam, adamKey, serviceKey } = world.ids;
        const { adams, nobodys, olives } = world.ids;
        const all = [adams, nobodys, olives].toSorted();
        const asAda = { type: "user", id: ada } as const;
        const asAdam = { type: "user", id: adam } as const;

        expect(await membersFor(world, asAdam, adamKey)).toEqual([adams]);
        expect(await membersFor(world, asAdam, adaKey)).toEqual([]);
        expect(await membersFor(world, { type: "apiKey", id: serviceKey })).toEqual([nobodys]);

        world.turn("on");
        expect(await membersFor(world, asAda, adaKey)).toEqual(all);
        expect(await membersFor(world, asAda, adaKeyByAdam)).toEqual([]);
        expect(await membersFor(world, { type: "apiKey", id: serviceKey })).toEqual([nobodys]);
      });

      /** @scenario "PP06c An aggregate opens to each reader the personal projects they may see" */
      it("does not open at all to someone with the right alone", async () => {
        const world = await acme("on");

        await expect(
          world.grantsFor({ type: "user", id: world.ids.vera }, world.ids.aggregate),
        ).rejects.toBeInstanceOf(PermissionDeniedError);
      });
    },
  );

  describe.skipIf(backend.skip)(
    "when somebody reads through a braid out of a personal project",
    () => {
      /** @scenario "PP06d Once closed, a braid out of a personal project opens only when its owner made it" */
      it.each(STATES)("opens only when the owner made it, whoever reads: %s", async (state) => {
        const world = await acme(state);
        const { ids } = world;
        const byOlive = await world.braidMadeBy(ids.olive);
        await world.braidMadeBy(ids.adam);
        await world.braidMadeBy(null);

        for (const reader of [ids.adam, ids.mia, ids.ada]) {
          const braids = await world.grantsFor({ type: "user", id: reader }, ids.shop);
          expect(braids.flatMap(({ via }) => via).toSorted()).toEqual([byOlive]);
        }
        expect(await world.looks()).toEqual([]);
      });

      /** @scenario "PP06d Once closed, a braid out of a personal project opens only when its owner made it" */
      it.each(STATES)(
        "is the owner's alone to make, whatever overseer access says: %s",
        async (state) => {
          const world = await acme(state);
          const { ids, app } = world;
          const mayBraid = async (id: string) =>
            (
              await app.checkByIds({
                principal: { type: "user", id },
                permission: "braids:manage",
                projectId: ids.olives,
              })
            ).allowed;

          expect([
            await mayBraid(ids.olive),
            await mayBraid(ids.adam),
            await mayBraid(ids.ada),
            await mayBraid(ids.vera),
          ]).toEqual([true, false, false, false]);
        },
      );
    },
  );

  describe.skipIf(backend.skip)(
    "when a visitor opens a public link into a personal project",
    () => {
      /** @scenario "PP06e Once closed, a public link opens only when the owner made it" */
      it.each(STATES)("opens only when the owner made it: %s", async (state) => {
        const world = await acme(state);
        const { ids } = world;

        const opens = async (maker: string | null) =>
          world.opensByLink(await world.linkMadeBy(maker));

        expect([await opens(ids.olive), await opens(ids.adam), await opens(null)]).toEqual([
          true,
          false,
          false,
        ]);
        expect(await world.looks()).toEqual([]);
      });
    },
  );

  describe.skipIf(backend.skip)(
    "when a bulk reader asks which projects it would look inside",
    () => {
      /** @scenario "PP18g A bulk reader learns which projects it would look inside" */
      it("names other people's for an admin, the right or a direct grant, and records nothing", async () => {
        const world = await acme("on");
        const { ids, app } = world;
        const inside = async (userId: string) =>
          [
            ...(await app.findPersonalProjectLooks({
              organizationId: ids.organizationId,
              principal: { type: "user", id: userId },
              projectIds: [ids.olives, ids.adams, ids.nobodys, ids.shop],
              permission: "analytics:view",
            })),
          ].toSorted();
        const everyone = async () => ({
          adam: await inside(ids.adam),
          vera: await inside(ids.vera),
          mia: await inside(ids.mia),
          hugo: await inside(ids.hugo),
          olive: await inside(ids.olive),
        });

        expect(await everyone()).toEqual({
          adam: [ids.nobodys, ids.olives].toSorted(),
          vera: [ids.adams, ids.nobodys, ids.olives].toSorted(),
          mia: [],
          hugo: [ids.nobodys],
          olive: [],
        });
        world.turn("off");
        expect(await everyone()).toEqual({
          adam: [],
          vera: [],
          mia: [],
          hugo: [ids.nobodys],
          olive: [],
        });
        expect(await world.looks()).toEqual([]);
      });
    },
  );
});
