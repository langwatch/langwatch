/**
 * @vitest-environment node
 * Keys and members in a personal project, on `/api/v1/dashboards` over the real REST and tRPC
 * runtimes and memory repositories: a key reaches its own and shared boards, never its owner's
 * Only me ones nor another key's; a legacy key reaches none; only the owner makes one in person.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 */
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
  recordProjectCredential,
} from "@langwatch/api/rest";
import { createTrpcRuntime, TrpcRootDefinition } from "@langwatch/api/trpc";
import type { Actor, RestResolvedProjectCredential } from "@langwatch/authorization";
import { restTestAuthorization, trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";

import {
  createDashboardTestApp,
  createDashboardTestAuthz,
  createDashboardTestProjects,
} from "../../app/__tests__/dashboard.fixture.ts";
import { MemoryDashboardRepositories } from "../../repositories/memory/memory.dashboard.repositories.ts";
import { boardRest, boardsReleased, releasedOrRefused } from "../board.rest.ts";
import { boardTrpcTransport } from "../board.trpc.ts";
import { dashboardWidgetCaller, dashboardWidgetUrl } from "../dashboard-widget.rest.ts";
import { projectKeyCredential } from "./project-key.fixture.ts";

type TestContext = { actor: { id: string } };

const ACME = "organization-acme";
const PERSONAL = "project-personal";
const ME = "member-me";
const SOMEONE = "member-someone";
const KEY = "key-first";
const OTHER_KEY = "key-second";
const LANGY_KEY = "key-langy-session";
const BOARDS = "/api/v1/dashboards";
const CODE = "export default () => null;";
const WIDGET = { name: "Usage", code: CODE, queries: [] };
const EDITOR = ["organization:view", "analytics:view", "analytics:create", "analytics:update"];

/** My personal project in Acme, with me in the app over tRPC and a door per key over REST. */
function world() {
  const repositories = MemoryDashboardRepositories.create();
  const app = createDashboardTestApp({
    repositories,
    dependencies: {
      projects: createDashboardTestProjects({
        organizations: { [PERSONAL]: ACME },
        personalOwners: { [PERSONAL]: ME },
      }),
      authz: createDashboardTestAuthz({ permissions: EDITOR }),
    },
  });
  const trpc = TrpcRootDefinition.forContext<TestContext>().create();
  /** A member in the app over tRPC, holding every editor grant. */
  const member = (id: string) =>
    createTrpcRuntime<TestContext>({
      root: trpc,
      procedure: trpc.procedure,
      members: trpcTestMembers<TestContext>({
        permits: (permission) => EDITOR.includes(permission),
      }),
    })
      .mount(boardTrpcTransport, () => app)
      .createCaller({ actor: { id } });
  const me = member(ME);

  /** The REST door admitting one credential in my personal project, as the door resolves it. */
  const door = ({
    actor,
    credential,
  }: {
    actor: Actor | null;
    credential: RestResolvedProjectCredential;
  }) => {
    const caller = { actor, scope: { tier: "project" as const, id: PERSONAL } };
    const admit = ({ request }: { request: Request }) => {
      recordProjectCredential(request, credential);
      return caller;
    };
    const hono = createRestRuntime({
      audit: { record: () => {} },
      authorization: restTestAuthorization(),
      identity: { authenticate: admit, identify: admit },
    }).mount(boardRest.router(), {
      app: () => app,
      middlewareContext: [
        bindMiddlewareContext(dashboardWidgetUrl, () => "https://app.langwatch.test/dashboards"),
        bindMiddlewareContext(dashboardWidgetCaller, () => ({ source: { kind: "api" as const } })),
        bindMiddlewareContext(boardsReleased, () => releasedOrRefused(true)),
      ],
      onError: canonicalErrorResponse,
    });
    return async (method: string, path: string, body?: unknown) => {
      const response = await hono.fetch(
        new Request(`http://api.test${BOARDS}${path}`, {
          method,
          headers: { "content-type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      );
      const text = await response.text();
      return { status: response.status, json: text === "" ? undefined : JSON.parse(text) };
    };
  };
  const personalKey = ({ actor, apiKeyId }: { actor: Actor | null; apiKeyId?: string }) =>
    projectKeyCredential({
      projectId: PERSONAL,
      actor,
      ...(apiKeyId === undefined ? {} : { apiKeyId }),
      isPersonal: true,
      ownerUserId: ME,
    });

  /** The door for a key that names nobody; null is a legacy key, which has no key id. */
  const keyDoor = (apiKeyId: string | null) => {
    const key = personalKey({ actor: null, ...(apiKeyId === null ? {} : { apiKeyId }) });
    const legacy = { type: "legacyProjectKey" as const, project: key.project };
    return door({ actor: null, credential: apiKeyId === null ? legacy : key });
  };

  /** The door for my Langy session's key, which names me. */
  const langyDoor = () => {
    const actor = { type: "user", id: ME } as const satisfies Actor;
    const key = personalKey({ actor, apiKeyId: LANGY_KEY });
    return door({ actor, credential: { ...key, isLangySessionKey: true } });
  };

  /** The door for a member's own API key, which names them. */
  const memberKeyDoor = (userId: string) => {
    const actor = { type: "user", id: userId } as const satisfies Actor;
    return door({ actor, credential: personalKey({ actor, apiKeyId: `key-of-${userId}` }) });
  };

  /** My Only me board made in the app, with a widget on it, and an Organization board of mine. */
  const myBoards = async () => {
    const mine = await me.create({ projectId: PERSONAL, name: "Mine" });
    const widget = await app.createDashboardWidget({
      ...WIDGET,
      projectId: PERSONAL,
      dashboardId: mine.id,
      viewer: { userId: ME },
    });
    const shared = await app.createBoard({
      projectId: PERSONAL,
      name: "Shared",
      createdById: ME,
      scope: "ORGANIZATION",
    });
    return { mine, widget, shared };
  };

  /** The board and its widgets as I, its author, read them in the app. */
  const asMe = async (dashboardId: string) => {
    const ref = { projectId: PERSONAL, dashboardId, viewer: { userId: ME } };
    const board = await app.getBoard(ref);
    const widgets = await app.listDashboardWidgets(ref);
    return { name: board.name, widgets: widgets.map(({ id }) => id) };
  };

  /** The key a board is stored with, which no answer carries. */
  const storedKeyOf = async (dashboardId: string) => {
    const [row] = await repositories.boards.findBoardsByIds({
      projectId: PERSONAL,
      dashboardIds: [dashboardId],
    });
    return row?.createdByApiKeyId;
  };

  /** Every board stored in my personal project, by name, whoever may see it. */
  const storedNames = async () => {
    const rows = await repositories.boards.findBoardsInProjects({ projectIds: [PERSONAL] });
    return rows.map(({ name }) => name).toSorted();
  };

  return {
    app,
    me,
    member,
    keyDoor,
    langyDoor,
    memberKeyDoor,
    myBoards,
    asMe,
    storedKeyOf,
    storedNames,
  };
}

const ids = (json: { data?: { id: string }[] } | undefined) => json?.data?.map(({ id }) => id);

/** Every read and write a key can ask of one board and one widget on it, each by its status. */
async function everyAsk({
  send,
  dashboardId,
  widgetId,
}: {
  send: ReturnType<ReturnType<typeof world>["keyDoor"]>;
  dashboardId: string;
  widgetId: string;
}) {
  const onBoard = `/${dashboardId}`;
  const onWidget = `${onBoard}/widgets/${widgetId}`;
  const statusOf = async (answer: Promise<{ status: number }>) => (await answer).status;
  return {
    open: await statusOf(send("GET", onBoard)),
    rename: await statusOf(send("PATCH", onBoard, { name: "Taken" })),
    widgets: await statusOf(send("GET", `${onBoard}/widgets`)),
    addWidget: await statusOf(send("POST", `${onBoard}/widgets`, WIDGET)),
    readWidget: await statusOf(send("GET", onWidget)),
    renameWidget: await statusOf(send("PATCH", onWidget, { name: "Taken" })),
    removeWidget: await statusOf(send("DELETE", onWidget)),
    remove: await statusOf(send("DELETE", onBoard)),
  };
}

const ALL_NOT_FOUND = {
  open: 404,
  rename: 404,
  widgets: 404,
  addWidget: 404,
  readWidget: 404,
  renameWidget: 404,
  removeWidget: 404,
  remove: 404,
};

describe("a key that names nobody, in my personal project", () => {
  describe("when it asks for my Only me board made in the app", () => {
    /** @scenario "A key that names nobody never reaches my Only me boards in my personal project" */
    it("answers every ask as not found, and my board and its widget are unchanged", async () => {
      const { keyDoor, myBoards, asMe } = world();
      const { mine, widget } = await myBoards();
      const send = keyDoor(KEY);

      const asked = await everyAsk({ send, dashboardId: mine.id, widgetId: widget.id });
      const opened = await send("GET", `/${mine.id}`);

      expect(asked).toEqual(ALL_NOT_FOUND);
      expect(opened.json?.code).toBe("dashboard_not_found");
      expect(await asMe(mine.id)).toEqual({ name: "Mine", widgets: [widget.id] });
    });

    /** @scenario "A key that names nobody never reaches my Only me boards in my personal project" */
    it("lists the Organization board and the key's own, never my Only me board", async () => {
      const { keyDoor, myBoards } = world();
      const { shared } = await myBoards();
      const send = keyDoor(KEY);
      const made = await send("POST", "", { name: "By key" });

      const listed = await send("GET", "");
      const opened = await send("GET", `/${shared.id}`);

      expect(ids(listed.json)).toEqual([shared.id, made.json.id]);
      expect([opened.status, opened.json?.name]).toEqual([200, "Shared"]);
    });
  });

  describe("when it makes a board", () => {
    /** @scenario "A key that names nobody never reaches my Only me boards in my personal project" */
    it("is Only me naming no author, and I see it in the app as the project's owner", async () => {
      const { me, keyDoor, storedKeyOf } = world();

      const made = await keyDoor(KEY)("POST", "", { name: "By key" });
      const listed = await me.getAll({ projectId: PERSONAL });
      const opened = await me.getById({ projectId: PERSONAL, dashboardId: made.json.id });

      expect([made.status, made.json.scope, made.json.createdById]).toEqual([201, "PRIVATE", null]);
      expect(listed.map(({ id }) => id)).toEqual([made.json.id]);
      expect([opened.name, await storedKeyOf(made.json.id)]).toEqual(["By key", KEY]);
      expect(opened).not.toHaveProperty("createdByApiKeyId");
    });

    /** @scenario "A key that names nobody never reaches my Only me boards in my personal project" */
    it("comes back in my star list without the key that made it", async () => {
      const { app, me, keyDoor, storedKeyOf } = world();
      const made = await keyDoor(KEY)("POST", "", { name: "By key" });
      await me.star({ projectId: PERSONAL, star: { kind: "board", dashboardId: made.json.id } });

      const starred = await app.listStarred({ projectId: PERSONAL, userId: ME });
      const boards = starred.flatMap((star) => (star.kind === "board" ? [star.dashboard] : []));

      expect(await storedKeyOf(made.json.id)).toBe(KEY);
      expect(boards.map(({ id }) => id)).toEqual([made.json.id]);
      expect(boards[0]).not.toHaveProperty("createdByApiKeyId");
    });

    /** @scenario "A key that names nobody reaches only the boards it made, not another key's" */
    it("opens and renames it, and adds, renames and removes its widgets", async () => {
      const { keyDoor } = world();
      const send = keyDoor(KEY);
      const made = await send("POST", "", { name: "By key" });
      const onBoard = `/${made.json.id}`;

      const opened = await send("GET", onBoard);
      const renamed = await send("PATCH", onBoard, { name: "Spend" });
      const added = await send("POST", `${onBoard}/widgets`, WIDGET);
      const onWidget = `${onBoard}/widgets/${added.json.id}`;
      const widgetRenamed = await send("PATCH", onWidget, { name: "Tokens" });
      const removed = await send("DELETE", onWidget);
      const left = await send("GET", `${onBoard}/widgets`);

      expect({
        opened: opened.status,
        renamed: renamed.json.name,
        added: added.status,
        widgetRenamed: widgetRenamed.json.name,
        removed: removed.status,
        left: left.json.data,
      }).toEqual({
        opened: 200,
        renamed: "Spend",
        added: 201,
        widgetRenamed: "Tokens",
        removed: 204,
        left: [],
      });
    });
  });

  describe("when I, the project's owner, reach a board the key made", () => {
    /** @scenario "A new board in my personal project starts at Only me and never offers Project" */
    it("opens, renames, adds a widget to and deletes it, naming no author", async () => {
      const { app, me, keyDoor } = world();
      const made = await keyDoor(KEY)("POST", "", { name: "By key" });
      const ref = { projectId: PERSONAL, dashboardId: made.json.id };

      const opened = await me.getById(ref);
      const renamed = await me.update({ ...ref, name: "Spend" });
      const widget = await app.createDashboardWidget({ ...WIDGET, ...ref, viewer: { userId: ME } });
      const library = await me.listInOrganization({ organizationId: ACME });
      await app.deleteBoard({ ...ref, viewer: { userId: ME } });

      expect({
        opened: [opened.name, opened.createdById],
        renamed: renamed.name,
        widget: widget.dashboardId,
        library: library.map(({ id, createdById, ownerName }) => [id, createdById, ownerName]),
        left: await me.getAll({ projectId: PERSONAL }),
      }).toEqual({
        opened: ["By key", null],
        renamed: "Spend",
        widget: made.json.id,
        library: [[made.json.id, null, null]],
        left: [],
      });
    });

    /** @scenario "A new board in my personal project starts at Only me and never offers Project" */
    it("refuses me a wider scope, as I am not its author, and it stays Only me", async () => {
      const { me, keyDoor } = world();
      const made = await keyDoor(KEY)("POST", "", { name: "By key" });
      const ref = { projectId: PERSONAL, dashboardId: made.json.id };

      const refused = await me.setScope({ ...ref, scope: "ORGANIZATION" }).then(
        () => "<answered>",
        (error: { cause?: { code?: string } }) => error.cause?.code,
      );

      expect(refused).toBe("dashboard_scope_author_only");
      expect((await me.getById(ref)).scope).toBe("PRIVATE");
    });
  });

  describe("when another member or another key asks for the board the key made", () => {
    /** @scenario "A key that names nobody reaches only the boards it made, not another key's" */
    it("answers each as not found, and I still open it", async () => {
      const { me, member, keyDoor } = world();
      const made = await keyDoor(KEY)("POST", "", { name: "By key" });
      const ref = { projectId: PERSONAL, dashboardId: made.json.id };
      const someone = member(SOMEONE);

      const theirs = await someone.getById(ref).then(
        () => "<answered>",
        (error: { cause?: { code?: string } }) => error.cause?.code,
      );
      const listed = await someone.getAll({ projectId: PERSONAL });
      const library = await someone.listInOrganization({ organizationId: ACME });
      const otherKey = await keyDoor(OTHER_KEY)("GET", `/${made.json.id}`);

      expect({ theirs, listed, library, otherKey: otherKey.status }).toEqual({
        theirs: "dashboard_not_found",
        listed: [],
        library: [],
        otherKey: 404,
      });
      expect((await me.getById(ref)).name).toBe("By key");
    });
  });

  describe("when a second key asks for the board the first key made", () => {
    /** @scenario "A key that names nobody reaches only the boards it made, not another key's" */
    it("answers every read and write as not found, and the first key still opens it", async () => {
      const { app, keyDoor } = world();
      const first = keyDoor(KEY);
      const second = keyDoor(OTHER_KEY);
      const made = await first("POST", "", { name: "By key" });
      const widget = await app.createDashboardWidget({
        ...WIDGET,
        projectId: PERSONAL,
        dashboardId: made.json.id,
        apiKeyId: KEY,
      });

      const listed = await second("GET", "");
      const asked = await everyAsk({
        send: second,
        dashboardId: made.json.id,
        widgetId: widget.id,
      });
      const stillOpened = await first("GET", `/${made.json.id}`);

      expect(ids(listed.json)).toEqual([]);
      expect(asked).toEqual(ALL_NOT_FOUND);
      expect([stillOpened.status, stillOpened.json.name]).toEqual([200, "By key"]);
    });
  });

  describe("when it is a legacy project key, with no key id", () => {
    /** @scenario "A key that names nobody never reaches my Only me boards in my personal project" */
    it("answers every ask on my Only me board as not found, and lists only the Organization board", async () => {
      const { keyDoor, myBoards, asMe } = world();
      const { mine, widget, shared } = await myBoards();
      const send = keyDoor(null);

      const listed = await send("GET", "");
      const asked = await everyAsk({ send, dashboardId: mine.id, widgetId: widget.id });

      expect(ids(listed.json)).toEqual([shared.id]);
      expect(asked).toEqual(ALL_NOT_FOUND);
      expect(await asMe(mine.id)).toEqual({ name: "Mine", widgets: [widget.id] });
    });

    /** @scenario "A new board in my personal project starts at Only me and never offers Project" */
    it("is refused a new board, told to use a key made for this project, and makes nothing", async () => {
      const { me, keyDoor } = world();

      const refused = await keyDoor(null)("POST", "", { name: "By legacy key" });
      const listed = await me.getAll({ projectId: PERSONAL });

      expect([refused.status, refused.json?.code]).toEqual([
        403,
        "dashboard_personal_project_needs_key",
      ]);
      expect(listed).toEqual([]);
    });
  });
});

describe("an administrator of my organization who is not my personal project's owner", () => {
  describe("when they make a board there, in the app or with an API key that names them", () => {
    /** @scenario "Another member is refused a new board in my personal project" */
    it("is refused each as owner only and makes nothing, while I and a key still make one", async () => {
      const { me, member, keyDoor, memberKeyDoor, storedNames } = world();

      const inApp = await member(SOMEONE)
        .create({ projectId: PERSONAL, name: "By admin" })
        .then(
          () => "<made>",
          (error: { cause?: { code?: string } }) => error.cause?.code,
        );
      const byKey = await memberKeyDoor(SOMEONE)("POST", "", { name: "By admin's key" });
      const refusedLeftNothing = await storedNames();
      const mine = await me.create({ projectId: PERSONAL, name: "Mine" });
      const keys = await keyDoor(KEY)("POST", "", { name: "By key" });

      expect({
        inApp,
        byKey: [byKey.status, byKey.json?.code],
        refusedLeftNothing,
      }).toEqual({
        inApp: "dashboard_personal_project_owner_only",
        byKey: [403, "dashboard_personal_project_owner_only"],
        refusedLeftNothing: [],
      });
      expect([mine.createdById, keys.status]).toEqual([ME, 201]);
      expect(await storedNames()).toEqual(["By key", "Mine"]);
    });
  });
});

describe("my Langy session's key, which names me, in my personal project", () => {
  describe("when it asks for my Only me board made in the app", () => {
    /** @scenario "A key that names nobody never reaches my Only me boards in my personal project" */
    it("reads as me: lists and opens my Only me board and its widget", async () => {
      const { langyDoor, myBoards } = world();
      const { mine, widget, shared } = await myBoards();
      const send = langyDoor();

      const listed = await send("GET", "");
      const opened = await send("GET", `/${mine.id}`);
      const widgets = await send("GET", `/${mine.id}/widgets`);

      expect(ids(listed.json)?.toSorted()).toEqual([mine.id, shared.id].toSorted());
      expect([opened.status, opened.json?.name]).toEqual([200, "Mine"]);
      expect(ids(widgets.json)).toEqual([widget.id]);
    });
  });

  describe("when it makes a board and adds a widget to it", () => {
    /** @scenario "A new board in my personal project starts at Only me and never offers Project" */
    it("makes an Only me board as me, and reopens the board and its widget", async () => {
      const send = world().langyDoor();
      const made = await send("POST", "", { name: "By Langy" });
      const onBoard = `/${made.json.id}`;
      const added = await send("POST", `${onBoard}/widgets`, WIDGET);

      const opened = await send("GET", onBoard);
      const widget = await send("GET", `${onBoard}/widgets/${added.json.id}`);

      expect([made.status, made.json.scope, made.json.createdById]).toEqual([201, "PRIVATE", ME]);
      expect([added.status, opened.status, opened.json?.name]).toEqual([201, 200, "By Langy"]);
      expect([widget.status, widget.json?.id]).toEqual([200, added.json.id]);
    });
  });
});
