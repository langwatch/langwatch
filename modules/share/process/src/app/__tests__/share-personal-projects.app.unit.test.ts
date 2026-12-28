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

/** `pinChanges` lists what reached the pins themselves, in order. */
type World = { app: ShareApi; pinChanges: readonly string[]; stop: () => Promise<void> };

/** Olive owns one project, and what authz answers of it holds with overseer access on or off. */
async function boot(): Promise<World> {
  const pinChanges: string[] = [];
  const pins = createShareTestDataRetention();
  const retention: DataRetentionApi = Object.assign(createShareTestDataRetention(), {
    pin: async (input: Parameters<DataRetentionApi["pin"]>[0]) => {
      pinChanges.push("pin");
      return pins.pin(input);
    },
    unpin: async () => {
      pinChanges.push("unpin");
    },
  });
  const projects: ProjectApi = Object.assign(createShareTestProjects(), {
    findOrganizationId: async () => "org-1",
  });
  const authz: AuthzApi = Object.assign(createShareTestAuthz(), {
    passesOwnerOnlyRule: async ({ asker, scope }: Parameters<AuthzApi["passesOwnerOnlyRule"]>[0]) =>
      scope.id !== OLIVES || (asker?.type === "user" && asker.id === "olive"),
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
  return { app: runtime.service(ShareApi), pinChanges, stop: () => runtime.stop() };
}

async function inWorld(run: (world: World) => Promise<void>): Promise<void> {
  const world = await boot();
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
  const linksOf = async ({ app }: World) => {
    const link = (projectId: string, userId: string | null) =>
      app.createShare({ projectId, ...TRACE, userId });
    return {
      olives: await link(OLIVES, "olive"),
      adams: await link(OLIVES, "adam"),
      nobodys: await link(OLIVES, null),
      adamsInShop: await link(SHOP, "adam"),
    };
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
