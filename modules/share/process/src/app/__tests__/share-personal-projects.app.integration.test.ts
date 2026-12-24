/**
 * Share links and pins in personal projects, over the installed module and its memory rows. The
 * fake answers as authz does: who may, and in which state, is tabled in authz's own suite.
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 * @vitest-environment node
 */
import { PermissionDeniedError } from "@langwatch/authorization";
import { AuthzApi } from "@langwatch/authz-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { bootInstalledProcess } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { ProjectApi } from "@langwatch/project-contract";
import { ShareApi, ShareLinkNotFoundError, type ShareViewer } from "@langwatch/share-contract";
import { StoredObjectApi } from "@langwatch/stored-object-contract";
import { describe, expect, it } from "vitest";

import { shareProcessModule } from "../../share.module.ts";
import {
  createShareTestAuthz,
  createShareTestDataRetention,
  createShareTestProjects,
  createShareTestStoredObjects,
} from "./share.fixture.ts";

const OLIVES = "project-olive";
const SHOP = "project-shop";
const TRACE = { resourceType: "TRACE", resourceId: "trace-1" } as const;
const VISITORS: readonly ShareViewer[] = [{ type: "anonymous" }, { type: "user", id: "mia" }];

type World = {
  app: ShareApi;
  /** What reached the pins themselves, in order. */
  pinChanges: readonly string[];
  /** The resource grants written on the ledger. */
  grantsWritten: () => number;
  /** From now on this person owns the project named Olive's; null is an owner nobody can name. */
  giveOlivesTo: (owner: string | null) => void;
  /** Olive's project before it was personal: anyone's link is made. */
  openOlives: () => void;
  closeOlives: () => void;
  stop: () => Promise<void>;
};

/** Olive owns one project, and what authz answers of it holds with overseer access on or off. */
async function boot({
  isOnEngine = false,
  sharing = { orgEnabled: true, projectEnabled: true },
}: {
  isOnEngine?: boolean;
  sharing?: { orgEnabled: boolean; projectEnabled: boolean };
} = {}): Promise<World> {
  const pinChanges: string[] = [];
  let owner: string | null = "olive";
  let isPersonal = true;
  let grants = 0;
  const pins = createShareTestDataRetention();
  const retention: DataRetentionApi = Object.assign(createShareTestDataRetention(), {
    pin: async (input: Parameters<DataRetentionApi["pin"]>[0]) => {
      pinChanges.push("pin");
      return pins.pin(input);
    },
    unpin: async () => {
      pinChanges.push("unpin");
    },
    autoPin: async (input: Parameters<DataRetentionApi["autoPin"]>[0]) => {
      pinChanges.push("autoPin");
      return pins.autoPin(input);
    },
  });
  const projects: ProjectApi = Object.assign(createShareTestProjects(), {
    findOrganizationId: async () => "org-1",
    findTraceSharingConfig: async () => sharing,
  });
  const authz: AuthzApi = Object.assign(createShareTestAuthz(), {
    isOnEngine: async () => isOnEngine,
    attachResourceGrant: async () => {
      grants += 1;
    },
    passesOwnerOnlyRule: async ({ asker, scope }: Parameters<AuthzApi["passesOwnerOnlyRule"]>[0]) =>
      !isPersonal || scope.id !== OLIVES || (asker?.type === "user" && asker.id === owner),
    authorizeContentPermission: async ({
      principal,
      projectId,
      permission,
    }: Parameters<AuthzApi["authorizeContentPermission"]>[0]) => {
      if (principal?.type === "user" && principal.id === "olive") return;
      throw new PermissionDeniedError({
        permission,
        scope: { type: "project", id: projectId },
        denialReason: "personal-project-private",
      });
    },
  });
  const runtime = await bootInstalledProcess({
    role: "api",
    modules: [shareProcessModule],
    config: {},
    stores: memoryStores(),
    peers: [
      testPeer({ token: AuthzApi, instance: authz }),
      testPeer({ token: DataRetentionApi, instance: retention }),
      testPeer({ token: ProjectApi, instance: projects }),
      testPeer({ token: StoredObjectApi, instance: createShareTestStoredObjects() }),
    ],
  });
  return {
    app: runtime.service(ShareApi),
    pinChanges,
    grantsWritten: () => grants,
    giveOlivesTo: (next) => {
      owner = next;
    },
    openOlives: () => {
      isPersonal = false;
    },
    closeOlives: () => {
      isPersonal = true;
    },
    stop: () => runtime.stop(),
  };
}

async function inWorld(
  run: (world: World) => Promise<void>,
  options: Parameters<typeof boot>[0] = {},
): Promise<void> {
  const world = await boot(options);
  try {
    await run(world);
  } finally {
    await world.stop();
  }
}

/** Whether every visitor gets the trace, or every one hears what a missing link says. */
async function opens({ app, token }: { app: ShareApi; token: string }): Promise<boolean> {
  const answers = await Promise.all(
    VISITORS.map((viewer) =>
      app.resolveForViewer({ token, viewer }).then(
        () => true,
        (error: unknown) => {
          if (error instanceof ShareLinkNotFoundError) return false;
          throw error;
        },
      ),
    ),
  );
  expect(new Set(answers).size).toBe(1);
  return answers[0]!;
}

describe("given three links to a trace in Olive's personal project", () => {
  const linksOf = async ({ app, openOlives, closeOlives }: World) => {
    const link = (projectId: string, userId: string | null) =>
      app.createShare({ projectId, ...TRACE, userId });
    openOlives();
    const links = {
      olives: await link(OLIVES, "olive"),
      adams: await link(OLIVES, "adam"),
      nobodys: await link(OLIVES, null),
      adamsInShop: await link(SHOP, "adam"),
    };
    closeOlives();
    return links;
  };

  /** @scenario "PP48 Only the owner's own links open her traces" */
  /** @scenario "PP48b With overseer access on, still only the owner's links open" */
  it("opens only the one she made, and any on a shared project", () =>
    inWorld(async (world) => {
      const { olives, adams, nobodys, adamsInShop } = await linksOf(world);
      const { app } = world;

      expect(await opens({ app, token: olives.token })).toBe(true);
      expect(await opens({ app, token: adams.token })).toBe(false);
      expect(await opens({ app, token: nobodys.token })).toBe(false);
      expect(await opens({ app, token: adamsInShop.token })).toBe(true);
    }));

  /** @scenario "PP48 Only the owner's own links open her traces" */
  it("serves the pictures of a link only while it opens", () =>
    inWorld(async (world) => {
      const { olives, adams } = await linksOf(world);
      const pictures = ({ id }: { id: string }) =>
        world.app.getPictureAddresses({
          shareId: id,
          projectId: OLIVES,
          urls: ["https://example.com/cat.png"],
        });

      expect(Object.keys(await pictures(olives))).toHaveLength(1);
      expect(await pictures(adams)).toEqual({});
    }));
});

describe("given a trace in Olive's personal project", () => {
  const pin = { projectId: OLIVES, traceId: "trace-1" };

  /** @scenario "PP56 Running a closed personal project never touches what is inside" */
  /** @scenario "PP40b With overseer access on, those routes still let in the owner alone" */
  it("lets only her pin or unpin it", () =>
    inWorld(async ({ app, pinChanges }) => {
      await expect(app.pinTrace(pin, { id: "adam" })).rejects.toThrow(PermissionDeniedError);
      await expect(app.unpinTrace(pin, { id: "adam" })).rejects.toThrow(PermissionDeniedError);
      expect(pinChanges).toEqual([]);

      await app.pinTrace(pin, { id: "olive" });
      await app.unpinTrace(pin, { id: "olive" });
      expect(pinChanges).toEqual(["pin", "unpin"]);
    }));
});

async function expectNothingWritten({ app, grantsWritten, pinChanges }: World): Promise<void> {
  expect(await app.listForResource({ projectId: OLIVES, ...TRACE })).toEqual([]);
  expect(grantsWritten()).toBe(0);
  expect(pinChanges).toEqual([]);
}

describe("given a share of a trace in Olive's personal project", () => {
  const share = ({ app }: World, userId: string | null | undefined) =>
    app.createShare({ projectId: OLIVES, ...TRACE, ...(userId === undefined ? {} : { userId }) });

  /** @scenario "PP48c A link that would open nothing is not made" */
  it.each([
    ["Adam", "adam", false],
    ["nobody", null, false],
    ["no maker at all", undefined, false],
    ["Adam, on the grants ledger", "adam", true],
    ["nobody, on the grants ledger", null, true],
  ])("refuses it for %s and writes nothing", (_who, userId, isOnEngine) =>
    inWorld(
      async (world) => {
        await expect(share(world, userId)).rejects.toMatchObject({
          code: "permission_denied",
          httpStatus: 403,
          meta: { permission: "traces:share", denialReason: "personal-project-private" },
        });

        await expectNothingWritten(world);
      },
      { isOnEngine },
    ),
  );

  /** @scenario "No link is written while trace sharing is off" */
  it.each([
    ["project", { orgEnabled: true, projectEnabled: false }, false],
    ["organization", { orgEnabled: false, projectEnabled: true }, false],
    ["project, on the grants ledger", { orgEnabled: true, projectEnabled: false }, true],
  ])("refuses Olive's own while sharing is off for the %s", (_where, sharing, isOnEngine) =>
    inWorld(
      async (world) => {
        await expect(share(world, "olive")).rejects.toMatchObject({
          code: "trace_sharing_disabled",
        });

        await expectNothingWritten(world);
      },
      { isOnEngine, sharing },
    ),
  );

  /** @scenario "PP48c A link that would open nothing is not made" */
  it("makes Olive's own, which stops opening once the project is no longer hers", () =>
    inWorld(async (world) => {
      const link = await share(world, "olive");
      expect(link.userId).toBe("olive");
      expect(await opens({ app: world.app, token: link.token })).toBe(true);

      world.giveOlivesTo(null);

      expect(await opens({ app: world.app, token: link.token })).toBe(false);
    }));
});
